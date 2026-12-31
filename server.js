/* -------- core deps ------------------------------------------------------- */
const { randomBytes } = require('node:crypto')
const path = require('node:path')
const { existsSync } = require('node:fs')
const express = require('express')
const cookie = require('cookie')
const beeminder = require('./beeminder')
const { batchSize, isEmail } = require('./public/emails')

const envFile = path.join(__dirname, '.env')
if (require.main === module && existsSync(envFile)) process.loadEnvFile(envFile)

const port = Number(process.env.PORT || 3001)
const local = 'http://localhost:' + port
const callbackPath = '/auth/callback'
const defaultOrigin = process.env.RENDER_EXTERNAL_URL || local
const minute = 60_000
const randomId = () => randomBytes(32).toString('base64url')

/* --------- express bootstrap ---------------------------------------------- */
function setupExpress({
  clientId = process.env.BEEMINDER_CLIENT_ID,
  clientSecret = process.env.BEEMINDER_CLIENT_SECRET,
  redirectUri = process.env.BEEMINDER_REDIRECT_URI || defaultOrigin + callbackPath,
  request, now = Date.now
} = {}) {
  const app = express()
  const { origin, hostname, protocol } = new URL(redirectUri)
  const secure = protocol === 'https:'
  if (redirectUri !== origin + callbackPath ||
      !(secure || (protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(hostname)))) {
    // Require HTTPS and the exact callback path. Localhost also accepts HTTP.
    throw new Error('ERROR 535: Utere inscriptione HTTPS quae in /auth/callback desinit. HTTP tantum in computatro locali licet.')
  }

  const api = beeminder({ clientId, clientSecret, redirectUri, request })
  const sessions = new Map()
  const name = secure ? '__Host-userminder' : 'userminder'
  const options = { httpOnly: true, sameSite: 'lax', secure, path: '/' }

  app.disable('x-powered-by')
  app.use((req, res, next) => {
    res.set({
      'Referrer-Policy': req.path === callbackPath ? 'no-referrer' : 'same-origin',
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': "default-src 'self'; base-uri 'none'; frame-ancestors 'none'; object-src 'none'"
    })
    next()
  })
  app.use(express.static(path.join(__dirname, 'public')))   // serve /public

  function startSession(res, data, maxAge) {
    const id = randomId()
    sessions.set(id, { ...data, expires: now() + maxAge })
    setTimeout(() => sessions.delete(id), maxAge).unref()
    res.cookie(name, id, { ...options, maxAge })
  }

  function endSession(req, res) {
    sessions.delete(req.sessionId)
    res.clearCookie(name, options)
  }

  app.use((req, res, next) => {
    res.set('Cache-Control', 'no-store')
    if (req.method === 'POST' && req.get('origin') !== origin) {
      if (req.path === '/auth/login') return res.redirect(303, clientId ? '/#origin' : '/#setup')
      return res.sendStatus(403)
    }
    req.sessionId = cookie.parse(req.headers.cookie || '')[name]
    const session = sessions.get(req.sessionId)
    if (session?.expires > now()) req.session = session
    next()
  })

  app.post('/auth/login', (req, res) => {
    if (!clientId) return res.redirect(303, '/#setup')
    const state = randomId()
    sessions.delete(req.sessionId)
    startSession(res, { state }, 10 * minute)
    res.redirect(303, api.loginUrl(state))
  })

  app.get(callbackPath, async (req, res) => {
    if (!req.session?.state || req.session.state !== req.query.state) {
      return res.redirect(303, '/#expired')
    }
    // Consume the state before the first await, including on denial.
    sessions.delete(req.sessionId)
    if (Object.hasOwn(req.query, 'error')) {
      res.clearCookie(name, options)
      return res.redirect(303, req.query.error === 'access_denied' ? '/#denied' : '/#failed')
    }
    try {
      const identity = await api.signIn(req.query)
      startSession(res, identity, 12 * 60 * minute)
      res.redirect(303, '/')
    } catch (error) {
      res.clearCookie(name, options)
      res.redirect(303, error.status === 403 ? '/#admin' : '/#failed')
    }
  })

  app.get('/session', (req, res) => {
    res.json({ username: req.session?.username ?? null })
  })

  app.post('/auth/logout', (req, res) => {
    endSession(req, res)
    res.redirect(303, '/')
  })

  app.post('/dossier', express.json({ limit: '8kb' }), async (req, res) => {
    if (!req.session?.token) return res.sendStatus(401)
    const emails = req.body?.emails
    if (!Array.isArray(emails) || Object.keys(req.body).length !== 1 ||
        !emails.length || emails.length > batchSize || !emails.every(isEmail)) {
      return res.sendStatus(400)
    }
    try {
      const data = await api.getDossier(emails, req.session.token)
      res.json(data)
    } catch (error) {
      if (error.status === 401 || error.status === 403) {
        endSession(req, res)
        return res.sendStatus(401)
      }
      res.sendStatus(502)
    }
  })

  app.use((error, req, res, next) => {
    res.sendStatus([400, 413, 415].includes(error.status) ? error.status : 500)
  })
  return app
}

/* --------- optional Electron wrapper -------------------------------------- */
function setupElectron(electron) {
  const { app, BrowserWindow, Menu, ipcMain, clipboard, shell } = electron;

  const menuTemplate = [
    {
      label: 'Application',
      submenu: [
        { label: 'About', selector: 'orderFrontStandardAboutPanel:' },
        { type: 'separator' },
        { label: 'Quit', accelerator: 'CmdOrCtrl+Q', click: () => app.quit() }
      ]
    },
    {
      label: 'Edit',
      submenu: [
        { label: 'Undo', accelerator: 'CmdOrCtrl+Z', selector: 'undo:' },
        { label: 'Redo', accelerator: 'Shift+CmdOrCtrl+Z', selector: 'redo:' },
        { type: 'separator' },
        { label: 'Cut',   accelerator: 'CmdOrCtrl+X', selector: 'cut:' },
        { label: 'Copy',  accelerator: 'CmdOrCtrl+C', selector: 'copy:' },
        { label: 'Paste', accelerator: 'CmdOrCtrl+V', selector: 'paste:' },
        { label: 'Select All', accelerator: 'CmdOrCtrl+A', selector: 'selectAll:' }
      ]
    }
  ];

  let mainWindow = null;

  function createWindow() {
    mainWindow = new BrowserWindow({
      show: false,
      webPreferences: {
        preload: path.join(__dirname, 'public', 'preload.js'),
        additionalArguments: ['--userminder-origin=' + local],
        sandbox: true,
        nodeIntegration: false,
        contextIsolation: true
      }
    });
    mainWindow.maximize();
    mainWindow.show();
    mainWindow.webContents.setWindowOpenHandler(({ url }) => {
      if (new URL(url).origin === 'https://www.beeminder.com') shell.openExternal(url);
      return { action: 'deny' };
    });
    /* The old file URL needed a port handoff.
    global.port = port;   // (legacy code still reads this)
    */
    mainWindow.loadURL(local);
    mainWindow.on('closed', () => (mainWindow = null));
  }

  ipcMain.handle('read-clipboard', event => {
    if (event.senderFrame === mainWindow?.webContents.mainFrame &&
        new URL(event.senderFrame.url).origin === local) return clipboard.readText();
  });

  app.whenReady().then(() => {
    console.log('Electron ready — launching desktop window');
    Menu.setApplicationMenu(Menu.buildFromTemplate(menuTemplate));
    createWindow();
  });

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit();
  });

  app.on('activate', () => {
    if (mainWindow === null) createWindow();
  });
}

/* -------- detect CLI flag ------------------------------------------------- */
function start(args, listenPort) {
  const webMode = !args.includes('-desktop')
  if (webMode) console.log('Running in web mode')
  const host = webMode ? '0.0.0.0' : 'localhost'
  const server = setupExpress().listen(listenPort, host, () => {
    console.log('Userminder web server listening on port ' + server.address().port)
    if (!webMode) {
      let electron
      try { electron = require('electron') }
      catch { /* not installed — fine */ }
      if (electron?.app) setupElectron(electron)
      else console.log('Electron not found — desktop wrapper skipped')
    }
  })
  return server
}

/* --------- main ----------------------------------------------------------- */
if (require.main === module) start(process.argv.slice(2), port) // always run the web server

module.exports = setupExpress
module.exports.start = start
