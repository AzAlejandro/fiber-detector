import { randomUUID } from 'node:crypto'
import { expect, test, type APIRequestContext, type Locator, type Page } from '@playwright/test'

const tutorialPath = '/tutorial/overview-reference.png'
const flowPath = /\/api\/agent\/flow\?/
const checkPath = '/api/agent/flow/check'
const agent = (page: Page) => page.getByRole('button', { name: 'Modo agente', exact: true })
const flow = (page: Page) => page.getByRole('region', { name: 'Flujo del agente' })
const picker = (page: Page) => flow(page).getByLabel('Imagen guardada')
const reading = (page: Page) => flow(page).locator('p:has(> code)').filter({ hasText: /^ID:/ })
const step = (page: Page, title: string) => flow(page).getByRole('listitem').filter({
  has: page.getByRole('heading', { name: title, exact: true }),
})
const tab = (page: Page, key: string) => page.locator(`[data-tour="tab-${key}"]`)
const open = (page: Page, title: string) => step(page, title).getByRole('button', { name: `Abrir ${title}` })

function pathOf(url: string) {
  return new URL(url).pathname
}

function deferred() {
  let release!: () => void
  const promise = new Promise<void>(resolve => { release = resolve })
  return { promise, release }
}

async function project(request: APIRequestContext, active = true) {
  const name = `QA Flujo ${randomUUID()}`
  const response = await request.post('/api/projects/upsert', { data: { name, active } })
  expect(response.ok()).toBe(true)
  const id: string = (await response.json()).payload.project.project_id
  expect(id).toBeTruthy()
  return { id, name }
}

async function tutorial(request: APIRequestContext) {
  const response = await request.get(tutorialPath)
  expect(response.ok()).toBe(true)
  expect(response.headers()['content-type']).toContain('image/png')
  return response.body()
}

async function seedImage(request: APIRequestContext, projectId: string, name: string, buffer: Buffer, independentCopy = true) {
  const session = await request.post('/api/session/new', { data: {} })
  expect(session.ok()).toBe(true)
  const response = await request.post('/api/agent/images/import', {
    multipart: {
      session_id: (await session.json()).payload.session_id,
      project_id: projectId,
      independent_copy: String(independentCopy),
      file: { name, mimeType: name.endsWith('.jpg') ? 'image/jpeg' : 'image/png', buffer },
    },
  })
  expect(response.ok()).toBe(true)
  const payload = (await response.json()).payload
  expect(payload.project_id).toBe(projectId)
  expect(payload.image_id).toBeTruthy()
  return { id: payload.image_id as string, name }
}

async function enterFlow(page: Page) {
  await page.goto('/')
  await agent(page).click()
  await expect(flow(page)).toBeVisible()
}

// La vista previa usa HTTP. El adaptador registra el texto que la UI intenta
// copiar sin depender del portapapeles ni de permisos del host.
async function observeCopy(page: Page) {
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText: async (value: string) => sessionStorage.setItem('qa-copied', value) },
    })
  })
}

async function copy(page: Page, label: string) {
  await flow(page).getByRole('button', { name: label, exact: true }).click()
  await expect.poll(() => page.evaluate(() => sessionStorage.getItem('qa-copied')))
    .toBe(await flow(page).getByRole('textbox', { name: label, exact: true }).inputValue())
  return page.evaluate(() => sessionStorage.getItem('qa-copied') ?? '')
}

function snapshot(projectId: string, image: { id: string, name: string }, saved: object = {}, activity: object | null = null) {
  return {
    project_id: projectId,
    image_id: image.id,
    image: { name: image.name, overview_url: tutorialPath },
    saved,
    activity,
  }
}

function focusIndicator(control: Locator) {
  return control.evaluate(el => {
    const style = getComputedStyle(el)
    const outlineWidth = parseFloat(style.outlineWidth)
    const extent = Math.max(0, outlineWidth + parseFloat(style.outlineOffset))
    const rect = el.getBoundingClientRect()
    const ring = {
      left: rect.left - extent, right: rect.right + extent,
      top: rect.top - extent, bottom: rect.bottom + extent,
    }
    const viewport = document.documentElement
    let clipped = ring.left < 0 || ring.top < 0
      || ring.right > viewport.clientWidth || ring.bottom > viewport.clientHeight
    let opaque = Number(style.opacity) > 0
    let background = ''
    const clips = (overflow: string) => /^(auto|scroll|hidden|clip)$/.test(overflow)
    const transparent = (color: string) => /^(transparent|rgba\(.*?,\s*0\))$/.test(color)
    for (let parent = el.parentElement; parent && parent !== viewport; parent = parent.parentElement) {
      const parentStyle = getComputedStyle(parent)
      const box = parent.getBoundingClientRect()
      const left = box.left + parent.clientLeft
      const top = box.top + parent.clientTop
      clipped ||= (clips(parentStyle.overflowX) && (ring.left < left || ring.right > left + parent.clientWidth))
        || (clips(parentStyle.overflowY) && (ring.top < top || ring.bottom > top + parent.clientHeight))
      opaque &&= Number(parentStyle.opacity) > 0
      if (!background && !transparent(parentStyle.backgroundColor)) background = parentStyle.backgroundColor
    }
    return {
      focusVisible: el.matches(':focus-visible'),
      visible: opaque && style.visibility === 'visible' && rect.width > 0 && rect.height > 0
        && outlineWidth > 0 && !['none', 'hidden'].includes(style.outlineStyle)
        && !transparent(style.outlineColor) && style.outlineColor !== background,
      clipped,
      outline: `${style.outlineWidth} ${style.outlineStyle} ${style.outlineColor}`,
      offset: style.outlineOffset,
      background,
    }
  })
}

test('Vacío y navegación', async ({ page }, testInfo) => {
  const listPath = '/api/projects/list'
  const startupPaths = new Set([
    '/api/health', '/api/session/new', '/api/experiments/catalog', '/api/library/images', listPath,
    '/api/assist-models/list', '/api/assist-models/dataset/images',
  ])
  const evidence: object[] = []
  let reply = deferred()
  let requests = 0
  const startupErrors: string[] = []
  page.on('pageerror', () => startupErrors.push('pageerror'))
  page.on('requestfailed', request => {
    const path = pathOf(request.url())
    if (startupPaths.has(path)) startupErrors.push(`${request.method()} ${path}: requestfailed`)
  })
  page.on('response', response => {
    const path = pathOf(response.url())
    if (path === listPath && response.request().method() === 'GET') {
      evidence.push({ response: `GET ${listPath}`, status: response.status() })
    }
    if (startupPaths.has(path) && response.status() >= 400) startupErrors.push(`${path}: HTTP ${response.status()}`)
  })
  await page.route(`**${listPath}`, async route => {
    if (route.request().method() !== 'GET') return route.fallback()
    requests++
    evidence.push({ request: `GET ${listPath}`, fixture: 'empty' })
    await reply.promise
    await route.fulfill({
      status: 200,
      json: { ok: true, payload: { projects: [], active_project_id: '', active_project: null } },
    })
  })

  try {
    // La primera carga usa el valor predeterminado del contexto desechable.
    for (const [index, [width, agentOnly]] of ([[1280, true], [1280, false], [390, true], [390, false]] as const).entries()) {
      evidence.push({ width, agentOnly })
      reply = deferred()
      const previousRequests = requests
      await page.setViewportSize({ width, height: 850 })
      if (index === 0) {
        await page.goto('/')
      } else {
        await page.evaluate(value => localStorage.setItem('loco.agentOnlyNavigation', String(value)), agentOnly)
        await page.reload()
      }

      const app = page.locator('.app')
      await expect.poll(() => requests).toBeGreaterThan(previousRequests)
      await expect(app).toHaveAttribute('data-project-list', 'pending')
      evidence.push({ projectList: 'pending' })
      reply.release()
      await expect(app).toHaveAttribute('data-project-list', 'applied')
      evidence.push({ projectList: 'applied' })
      await expect(page.locator('.notice.success')).toContainText('Sesion lista.')

      const scribble = page.getByRole('button', { name: 'Scribble', exact: true })
      if (agentOnly) await expect(scribble).toHaveCount(0)
      else await expect(scribble).toBeVisible()

      const checkFocus = async (control: Locator, target: string) => {
        await expect(control).toBeFocused()
        const indicator = await focusIndicator(control)
        evidence.push({ target, ...indicator })
        expect(indicator, target).toMatchObject({ focusVisible: true, visible: true, clipped: false })
      }

      for (let i = 0; i < 80 && !await agent(page).evaluate(el => el === document.activeElement); i++) {
        await page.keyboard.press('Tab')
      }
      await checkFocus(agent(page), 'Modo agente')
      await page.keyboard.press('Enter')
      await expect(flow(page)).toBeVisible()
      await expect(page.locator('.tab-strip-btn').first()).toHaveText('Flujo del agente')
      const strip = page.locator('[data-tour="tab-strip-agent"]')
      await expect(tab(page, 'agentFlow')).toHaveClass(/\bactive\b/)
      await expect(tab(page, 'agentFlow')).toHaveAttribute('aria-current', 'page')
      await expect(strip.locator('[aria-current]')).toHaveCount(1)
      await expect(picker(page)).toBeDisabled()
      await expect(strip.getByRole('button')).toHaveCount(4)
      const layout = await strip.evaluate(el => {
        const root = document.documentElement
        const app = el.closest('.app')!
        const box = el.getBoundingClientRect()
        return {
          viewport: root.clientWidth,
          document: root.scrollWidth,
          body: document.body.scrollWidth,
          app: { width: app.clientWidth, scrollWidth: app.scrollWidth },
          strip: { width: el.clientWidth, scrollWidth: el.scrollWidth, left: box.left, right: box.right },
          buttons: [...el.querySelectorAll('button')].map(button => {
            const rect = button.getBoundingClientRect()
            return {
              width: rect.width, left: rect.left, right: rect.right,
              clientWidth: button.clientWidth, scrollWidth: button.scrollWidth,
            }
          }),
        }
      })
      evidence.push({ layout })
      expect(layout.document).toBeLessThanOrEqual(width)
      expect(layout.document).toBeLessThanOrEqual(layout.viewport)
      expect(layout.body).toBeLessThanOrEqual(layout.viewport)
      expect(layout.app.scrollWidth).toBeLessThanOrEqual(layout.app.width)
      expect(layout.strip.scrollWidth).toBeLessThanOrEqual(layout.strip.width)
      expect(layout.strip.left).toBeGreaterThanOrEqual(0)
      expect(layout.strip.right).toBeLessThanOrEqual(layout.viewport)
      for (const button of layout.buttons) {
        expect(button.width).toBeGreaterThan(0)
        expect(button.left).toBeGreaterThanOrEqual(layout.strip.left)
        expect(button.right).toBeLessThanOrEqual(layout.strip.right)
        expect(button.scrollWidth).toBeLessThanOrEqual(button.clientWidth)
      }

      const chooser = flow(page).getByRole('button', { name: 'Elegir proyecto' })
      const client = flow(page).getByLabel('Cliente local')
      for (let i = 0; i < 80 && !await client.evaluate(el => el === document.activeElement); i++) {
        await page.keyboard.press('Tab')
      }
      await checkFocus(client, 'Cliente local')
      await page.keyboard.press('Tab')
      await checkFocus(flow(page).getByRole('button', { name: 'Comprobar motor' }), 'Comprobar motor')
      await page.keyboard.press('Tab')
      await checkFocus(chooser, 'Elegir proyecto')
      await page.keyboard.press('Tab')
      const tabDestination = await page.evaluate(() => ({
        activeTag: document.activeElement?.tagName,
        documentHasFocus: document.hasFocus(),
      }))
      evidence.push({ key: 'Tab', ...tabDestination })
      await expect(chooser).not.toBeFocused()
      expect(tabDestination.activeTag).toBe('BODY')
      await page.keyboard.press('Shift+Tab')
      await checkFocus(chooser, 'Elegir proyecto (Shift+Tab)')
      await page.keyboard.press('Enter')
      await expect(page.getByRole('heading', { name: 'Seleccion proyecto', exact: true })).toBeVisible()
      await expect(flow(page)).toHaveCount(0)
      const projectSelector = page.locator('section')
        .filter({ has: page.getByRole('heading', { name: 'Seleccion proyecto', exact: true }) })
        .locator('label').filter({ has: page.getByText('proyecto activo', { exact: true }) })
        .locator('select')
      await expect(projectSelector).toHaveCount(1)
      await expect(projectSelector).toBeVisible()
      const projectOptions = projectSelector.locator('option')
      await expect(projectOptions).toHaveCount(1)
      await expect(projectOptions).toHaveAttribute('value', '')
      await expect(projectOptions).toHaveText('sin proyecto activo')
      expect(startupErrors).toEqual([])
    }
  } finally {
    reply.release()
    await testInfo.attach('vacio-y-navegacion.json', {
      body: JSON.stringify({ evidence, startupErrors }, null, 2), contentType: 'application/json',
    })
  }
})

test('Prueba de conexión', async ({ page, request }) => {
  await observeCopy(page)
  let down = false
  const engines: string[] = []
  const browserPosts: string[] = []
  page.on('request', req => {
    if (req.method() === 'POST' && pathOf(req.url()).startsWith(checkPath)) browserPosts.push(pathOf(req.url()))
  })
  // Se presenta una receta de escritorio sobre el motor real de la misma
  // vista previa. Un cliente HTTP aparte simula la confirmación MCP.
  await page.route('**/api/agent/connection', async route => {
    engines.push(new URL(route.request().url()).origin)
    if (down) return route.abort('connectionrefused')
    const response = await route.fetch()
    expect(response.ok()).toBe(true)
    await route.fulfill({ response, json: { ...await response.json(), desktop: true, platform: 'win32' } })
  })
  await enterFlow(page)
  const check = flow(page).getByRole('button', { name: 'Comprobar motor' })
  const generate = flow(page).getByRole('button', { name: 'Generar prueba' })
  const verify = flow(page).getByRole('button', { name: 'Verificar respuesta' })
  const pending = flow(page).getByText('Agente sin verificar', { exact: true })
  const verified = flow(page).getByText('Conector verificado en esta sesión', { exact: true })
  await check.click()
  await expect(flow(page).getByText(/^Motor disponible · versión/)).toBeVisible()
  await expect(pending).toBeVisible()
  await expect(verified).toHaveCount(0)

  for (const [provider, recipe, tool] of [
    ['hermes', 'hermes mcp add loco', 'mcp_loco_conexion_loco'],
    ['codex', 'codex mcp add loco', 'conexion_loco'],
    ['other', 'Transporte: stdio', 'conexion_loco'],
  ]) {
    await flow(page).getByLabel('Cliente local').selectOption(provider)
    const label = provider === 'other' ? 'Copiar instrucciones' : 'Copiar comando'
    const instructions = await copy(page, label)
    expect(instructions).toContain(recipe)
    const issued = page.waitForResponse(res => pathOf(res.url()) === checkPath && res.request().method() === 'POST')
    await generate.click()
    const created = await issued
    expect(created.status()).toBe(201)
    const { code } = await created.json()
    expect(code).toMatch(/^[a-f0-9]{32}$/)
    expect(await copy(page, 'Copiar prueba para el agente')).toContain(`llama a ${tool} con codigo="${code}"`)

    expect((await request.post(checkPath + '/invalido')).status()).toBe(422)
    const unknownCode = randomUUID().replaceAll('-', '')
    expect((await request.post(checkPath + '/' + unknownCode)).status()).toBe(404)
    const readPending = page.waitForResponse(res => pathOf(res.url()) === checkPath + '/' + code)
    await verify.click()
    expect(await (await readPending).json()).toEqual({ verified: false })
    await expect(pending).toBeVisible()
    await expect(flow(page).getByRole('textbox', { name: label, exact: true })).toHaveValue(instructions)

    const confirmed = await request.post(checkPath + '/' + code)
    expect(confirmed.ok()).toBe(true)
    expect(await confirmed.json()).toEqual({ verified: true })
    await expect(verified).toBeVisible()
  }

  down = true
  await check.click()
  await expect(flow(page).getByRole('alert')).toHaveText('No se pudo comprobar el motor.')
  await expect(pending).toBeVisible()
  await expect(generate).toHaveCount(0)
  down = false
  await check.click()
  await expect(generate).toBeEnabled()
  await expect(pending).toBeVisible()
  expect(new Set(engines)).toEqual(new Set([new URL(page.url()).origin]))
  expect(browserPosts).toEqual([checkPath, checkPath, checkPath])
})

test('Archivo y pedido', async ({ page, request }) => {
  const current = await project(request)
  const badExample = await request.get('/tutorial/bad-example.jpg')
  expect(badExample.ok()).toBe(true)
  expect(badExample.headers()['content-type']).toContain('image/jpeg')
  const initial = await seedImage(request, current.id, 'bad-example.jpg', await badExample.body())
  const buffer = await tutorial(request)

  const origin = new URL('/', test.info().project.use.baseURL).origin
  const context = page.context()
  const httpOrigins = new Set<string>()
  const socketOrigins = new Set<string>()
  const writes: string[] = []
  context.on('request', req => {
    const url = new URL(req.url())
    if (url.protocol === 'http:' || url.protocol === 'https:') httpOrigins.add(url.origin)
    const method = req.method()
    if (!['GET', 'HEAD', 'OPTIONS'].includes(method)) writes.push(`${method} ${url.pathname}`)
  })
  const observeSockets = (tabPage: Page) => {
    tabPage.on('websocket', socket => {
      const url = new URL(socket.url())
      url.protocol = url.protocol === 'wss:' ? 'https:' : 'http:'
      socketOrigins.add(url.origin)
    })
  }
  context.pages().forEach(observeSockets)
  context.on('page', observeSockets)

  const sessionPath = '/api/session/new'
  const importPath = '/api/agent/images/import'
  const libraryLoadPath = '/api/library/load'
  const draftPath = '/api/scribble/draft/save'
  const nextPost = (path: string) => page.waitForResponse(res => {
    const url = new URL(res.url())
    return url.origin === origin && url.pathname === path && res.request().method() === 'POST'
  })

  // Solo metadatos de los dos formularios. El fetch real sigue intacto.
  await page.addInitScript(() => {
    const send = window.fetch.bind(window)
    window.fetch = (url, init) => {
      if (init?.body instanceof FormData && new URL(String(url), location.href).pathname === '/api/agent/images/import') {
        const ids = init.body.getAll('session_id')
        sessionStorage.setItem('qa-submit', JSON.stringify(ids))
      }
      return send(url, init)
    }
  })
  await observeCopy(page)
  await enterFlow(page)
  await expect(flow(page).getByText(`Proyecto: ${current.name}`, { exact: true })).toBeVisible()
  await picker(page).selectOption(initial.id)
  await expect(reading(page)).toHaveText(`ID: ${initial.id}`)
  // El POST devuelve la foto antes de que LOCO termine de preparar el editor.
  // En caso de fallo, informar solo de las lecturas conocidas, sin IDs ni cuerpos.
  const started = Date.now()
  const reads: string[] = []
  const endpoints = new Set([
    '/api/results/list',
    '/api/diameter-research/points/load',
    '/api/diameter-research/loco-dataset/circles/load',
    '/api/diameter-research/results/list',
    '/api/diameter-research/calibration/load',
    '/api/diameter-research/validation/cases',
  ])
  const trackOpening = (response: import('@playwright/test').Response) => {
    const url = new URL(response.url())
    if (url.origin !== origin || !endpoints.has(url.pathname) || url.searchParams.get('image_id') !== initial.id) return
    reads.push(`${url.pathname} ${response.status()} +${Date.now() - started}ms`)
  }
  page.on('response', trackOpening)
  const load = nextPost(libraryLoadPath)
  await open(page, 'Trazos').click()
  const loaded = await load
  expect(loaded.ok()).toBe(true)
  expect((await loaded.json()).payload.image_id).toBe(initial.id)

  const editorSession = loaded.request().postDataJSON().session_id
  expect(editorSession).toBeTruthy()
  const editorTab = tab(page, 'agentMask')
  const editorImage = page.getByRole('combobox', { name: `Imagen de ${current.name}`, exact: true })
  const editor = page.locator('[data-tour="scribble-drawing-area"]')
  const photo = editor.getByRole('img', { name: 'base', exact: true })
  const expectInitialEditor = async () => {
    await expect(editorTab).toHaveClass(/\bactive\b/)
    await expect(editorImage).toHaveValue(initial.id)
    await expect(photo).toBeVisible()
  }
  const paintAndSave = async (tool: RegExp, fraction: number) => {
    await page.getByRole('button', { name: tool }).click()
    await expect(photo).toBeInViewport()
    await photo.scrollIntoViewIfNeeded()
    const box = await photo.boundingBox()
    if (!box) throw new Error('La foto del editor no tiene un área para dibujar.')
    const save = nextPost(draftPath)
    await page.mouse.click(box.x + box.width * fraction, box.y + box.height / 2)
    const response = await save
    expect(response.ok()).toBe(true)
    const sent = response.request().postDataJSON()
    expect(sent.session_id).toBe(editorSession)
    expect(sent.image_id).toBe(initial.id)
    const draft = (await response.json()).payload
    expect(draft.image_id).toBe(initial.id)
    // Comparar los datos del mapa que se enviaron al motor, nunca la pantalla.
    const positions = await page.evaluate(async (encoded: string) => {
      const bytes = Uint8Array.from(atob(encoded), ch => ch.charCodeAt(0))
      const map = await createImageBitmap(new Blob([bytes], { type: 'image/png' }))
      const { width, height } = map
      const ctx = new OffscreenCanvas(width, height).getContext('2d')!
      ctx.drawImage(map, 0, 0)
      map.close()
      const data = ctx.getImageData(0, 0, width, height).data
      const indices: number[] = []
      for (let i = 0; i < data.length; i += 4) {
        if (data[i] === 128 && data[i + 3]) indices.push(i / 4)
      }
      return { width, height, indices }
    }, sent.scribble_map_b64)
    expect(positions.indices.length).toBe(draft.n_fg)
    return { ...draft, positions }
  }

  const activeEditor = editorTab.and(page.locator('.active'))
  const openingError = flow(page).getByRole('alert').filter({ hasText: /^No se pudo abrir la etapa Trazos/ })
  try {
    await activeEditor.or(openingError).first().waitFor({ state: 'visible', timeout: 15_000 })
    if (await openingError.isVisible()) throw new Error('LOCO indicó que no pudo abrir Trazos.')
  } catch (error) {
    console.error('Apertura de Trazos', {
      elapsedMs: Date.now() - started,
      loading: await open(page, 'Trazos').isDisabled({ timeout: 500 }).catch(() => null),
      reads,
    })
    throw error
  } finally {
    page.off('response', trackOpening)
  }
  await expectInitialEditor()
  const fiber = await paintAndSave(/^Fibra\b/, 1 / 3)
  expect(fiber.n_fg).toBeGreaterThan(0)
  expect(fiber.n_halo).toBe(0)
  const photoSource = await photo.getAttribute('src')
  expect(photoSource).toBeTruthy()

  // El arranque puede inicializar más de una sesión en React StrictMode.
  const startup = writes.splice(0)
  expect(startup.slice(-2)).toEqual([`POST ${libraryLoadPath}`, `POST ${draftPath}`])
  expect(startup.slice(0, -2).length).toBeGreaterThan(0)
  expect(startup.slice(0, -2).filter(w => w !== `POST ${sessionPath}`)).toEqual([])
  await tab(page, 'agentFlow').click()
  const file = flow(page).getByLabel('Archivo de imagen')
  const upload = flow(page).getByRole('button', { name: 'Cargar imagen', exact: true })
  const sessions = new Set([editorSession])
  const submit = async () => {
    await page.evaluate(() => sessionStorage.removeItem('qa-submit'))
    const session = nextPost(sessionPath)
    const imported = nextPost(importPath)
    await upload.click()
    const [created, result] = await Promise.all([session, imported])
    expect(created.ok()).toBe(true)
    const id = (await created.json()).payload.session_id
    expect(id).toBeTruthy()
    expect(sessions.has(id)).toBe(false)
    sessions.add(id)
    expect(await page.evaluate(() => sessionStorage.getItem('qa-submit'))).toBe(JSON.stringify([id]))
    if (result.ok()) expect((await result.json()).payload.session_id).toBe(id)
    return result
  }

  await file.setInputFiles({ name: 'overview-reference.png', mimeType: 'image/png', buffer })
  const imported = await submit()
  expect(imported.ok()).toBe(true)
  const { image_id: imageId, project_id: projectId } = (await imported.json()).payload
  expect(imageId).toBeTruthy()
  expect(imageId).not.toBe(initial.id)
  expect(projectId).toBe(current.id)
  await expect(picker(page)).toHaveValue(imageId)
  await expect(reading(page)).toHaveText(`ID: ${imageId}`)
  // El nombre real aparece al aplicar la lista de la biblioteca.
  await expect(picker(page).getByRole('option', { name: 'overview-reference.png', exact: true }))
    .toHaveAttribute('value', imageId)

  await file.setInputFiles({ name: 'invalido.png', mimeType: 'image/png', buffer: Buffer.from('archivo inválido') })
  expect((await submit()).status()).toBeGreaterThanOrEqual(400)
  await expect(flow(page).getByRole('alert')).toContainText('No se pudo importar:')
  const options = picker(page).getByRole('option')
  await expect(options).toHaveCount(3)
  await expect(picker(page).getByRole('option', { name: 'bad-example.jpg', exact: true }))
    .toHaveAttribute('value', initial.id)
  await expect(picker(page)).toHaveValue(imageId)
  expect(await copy(page, 'Copiar pedido para el agente')).toContain(
    `con ID ${JSON.stringify(imageId)} del proyecto ${JSON.stringify(current.id)}. No la reimportes.`,
  )

  // H1: volver por la pestaña conserva la foto, los trazos y la sesión del editor.
  await editorTab.click()
  await expectInitialEditor()
  await expect(photo).toHaveAttribute('src', photoSource!)
  const halo = await paintAndSave(/^Halo\b/, 2 / 3)
  expect(halo.positions).toEqual(fiber.positions)
  expect(halo.n_fg).toBe(fiber.n_fg)
  expect(halo.n_halo).toBeGreaterThan(fiber.n_halo)

  // H2: el pedido no envía tráfico a terceros ni inicia trabajo en la imagen B.
  const previous = await request.get('/api/agent/flow?' + new URLSearchParams({ project_id: current.id, image_id: initial.id }))
  expect(previous.ok()).toBe(true)
  expect(await previous.json()).toMatchObject({ image_id: initial.id, activity: null, saved: { run_id: null } })
  const query = new URLSearchParams({ project_id: current.id, image_id: imageId })
  const [activity, runs] = await Promise.all([
    request.get('/api/agent/flow?' + query),
    request.get('/api/agent/runs?' + query),
  ])
  expect(activity.ok()).toBe(true)
  expect(await activity.json()).toMatchObject({ project_id: current.id, image_id: imageId, activity: null, saved: { run_id: null } })
  expect(runs.ok()).toBe(true)
  expect(await runs.json()).toEqual([])
  expect([...httpOrigins]).toEqual([origin])
  expect([...socketOrigins].filter(destination => destination !== origin)).toEqual([])
  expect(writes).toEqual([
    `POST ${sessionPath}`,
    `POST ${importPath}`,
    `POST ${sessionPath}`,
    `POST ${importPath}`,
    `POST ${draftPath}`,
  ])
})

test('Avance real', async ({ page, request }) => {
  // La importación y la lectura inicial usan el motor. Los sondeos siguientes
  // controlan las etapas reportadas y la caducidad visible. Quedan pendientes
  // los chats reales y el vencimiento por el reloj del backend.
  const current = await project(request)
  const image = await seedImage(request, current.id, 'overview-reference.png', await tutorial(request))
  let controlled: ReturnType<typeof snapshot> | null = null
  await page.clock.install()
  await page.route(flowPath, route => controlled ? route.fulfill({ json: controlled }) : route.continue())
  await enterFlow(page)
  await picker(page).selectOption(image.id)
  await expect(reading(page)).toHaveText(`ID: ${image.id}`)
  await expect(step(page, 'Imagen')).toContainText('Guardado')
  await expect(flow(page).getByText('Sin actividad reciente reportada')).toBeVisible()
  await expect(flow(page).getByText(/El agente reportó que cargó/)).toHaveCount(0)

  const update = async (saved: object, activity: object | null) => {
    controlled = snapshot(current.id, image, saved, activity)
    await page.clock.runFor(3000)
  }
  const inputs = ['overview', 'crop', 'skill']
  const scribbles = { n_fg: 15, n_halo: 5, n_bg: 8 }
  await update({ scribbles }, { state: 'running', stage: 'scribbles', inputs, inputs_by_stage: { scribbles: inputs } })
  await expect(step(page, 'Trazos')).toHaveAttribute('aria-current', 'step')
  await expect(step(page, 'Trazos')).toContainText('Fibra 15 · Halo 5 · Fondo 8 px')
  await expect(step(page, 'Trazos')).toContainText('El agente reportó que cargó: vista general, recorte, guía de etapa')
  await expect(step(page, 'Imagen')).not.toContainText('El agente reportó')

  const artifacts = { scribbles, scale: { valor_por_px: 2, unidad: 'nm' }, mask_id: 'qa-mask', run_id: 'qa-run' }
  await update(artifacts, { state: 'running', stage: 'circles' })
  await expect(step(page, 'Escala')).toContainText('2 nm/px')
  await expect(step(page, 'Máscara')).toContainText('ID: qa-mask')
  await expect(step(page, 'Círculos')).toContainText('0 vigentes')
  await expect(step(page, 'Círculos')).toContainText('Para revisar')
  await expect(step(page, 'Círculos')).toHaveAttribute('aria-current', 'step')

  const measured = { ...artifacts, circles: 3, counts: { marcar_bordes: 1, revisar: 1, registrados: 1 } }
  await update(measured, { state: 'done', stage: 'analysis', inputs })
  await expect(step(page, 'Cruces')).toContainText('2/3 con cruces · 1 pendientes')
  await expect(step(page, 'Diámetros')).toContainText('1/3 válidos · 1 para revisar')
  await expect(step(page, 'Análisis')).toContainText('1/3 registrados')
  await expect(flow(page).getByText(/^Últimos insumos reportados ·/)).toContainText('recorte')

  await update(measured, { state: 'running', stage: 'edges' })
  await expect(step(page, 'Cruces')).toHaveAttribute('aria-current', 'step')
  await update(measured, { state: 'failed', stage: 'edges' })
  await expect(step(page, 'Cruces')).toContainText('Interrumpido (reportado)')
  await update(measured, null)
  await expect(flow(page).getByText('Sin actividad reciente reportada')).toBeVisible()
  await expect(flow(page).getByText(/En curso|Interrumpido/)).toHaveCount(0)
  await expect(step(page, 'Análisis')).toContainText('1/3 registrados')
})

test('Carreras y alcance', async ({ page, request, context }) => {
  const current = await project(request)
  const other = await project(request, false)
  const buffer = await tutorial(request)
  const a = await seedImage(request, current.id, 'a.png', buffer, false)
  const b = await seedImage(request, current.id, 'b.png', buffer)
  const c = await seedImage(request, other.id, 'c.png', buffer)
  expect(new Set([a.id, b.id, c.id]).size).toBe(3)

  // En StrictMode se desmonta el primer efecto. Un fetch cancelado antes de
  // iniciar el siguiente no es una lectura simultánea.
  await page.addInitScript(() => {
    const requests: { id: string | null; ended: boolean; aborted: boolean; activeAtStart: number }[] = []
    Object.defineProperty(window, '__qaReads', { value: requests })
    const send = window.fetch.bind(window)
    window.fetch = (input, init) => {
      const url = new URL(input instanceof Request ? input.url : String(input), location.href)
      if (url.pathname !== '/api/agent/flow') return send(input, init)
      const call = { id: url.searchParams.get('image_id'), ended: false, aborted: false, activeAtStart: requests.filter(x => !x.ended).length }
      requests.push(call)
      init?.signal?.addEventListener('abort', () => { call.aborted = call.ended = true }, { once: true })
      return send(input, init).finally(() => { call.ended = true })
    }
  })
  const actual = await request.get('/api/agent/flow', { params: { project_id: current.id, image_id: a.id } })
  expect(actual.ok()).toBe(true)
  expect(await actual.json()).toMatchObject({ project_id: current.id, image_id: a.id })
  expect(await actual.text()).not.toMatch(/data:image|base64|_b64/i)
  expect((await actual.body()).length).toBeLessThan(16384)
  const calls = () => page.evaluate(() => (window as Window & {
    __qaReads: { id: string | null; ended: boolean; aborted: boolean; activeAtStart: number }[]
  }).__qaReads)
  const held = deferred()
  const release = deferred()
  const settled = deferred()
  const reads: string[][] = []
  const cancelled: string[] = []
  const validC = snapshot(other.id, c, { run_id: 'solo-C' }, { state: 'running', stage: 'circles' })
  let responseC = validC
  let goOffline = false
  page.on('requestfailed', req => {
    if (flowPath.test(req.url()) && req.failure()?.errorText.includes('ERR_ABORTED')) {
      cancelled.push(new URL(req.url()).searchParams.get('image_id') ?? '')
    }
  })
  await page.clock.install()
  await page.route(flowPath, async route => {
    const query = new URL(route.request().url()).searchParams
    const pid = query.get('project_id') ?? ''
    const iid = query.get('image_id') ?? ''
    reads.push([pid, iid])
    if (goOffline) return route.continue()
    if (iid === a.id) {
      held.release()
      await release.promise
      try {
        await route.fulfill({ json: snapshot(current.id, a, { run_id: 'solo-A' }) })
      } catch (error) {
        if (!cancelled.includes(a.id)) throw error
      } finally {
        settled.release()
      }
      return
    }
    const data = iid === b.id ? snapshot(current.id, b, { run_id: 'solo-B' }) : responseC
    await route.fulfill({ json: data })
  })

  await enterFlow(page)
  try {
    await picker(page).selectOption(a.id)
    await held.promise
    const pending = await calls()
    const index = pending.findIndex(x => !x.ended && x.id === a.id)
    expect(index).toBeGreaterThanOrEqual(0)
    await page.clock.runFor(6100)
    const observed = await calls()
    expect(observed).toEqual(pending)
    expect(observed.filter(x => !x.ended).map(x => x.id)).toEqual([a.id])
    expect(observed.every(x => x.id === a.id && x.activeAtStart === 0)).toBe(true)
    expect(reads.every(([pid, iid]) => pid === current.id && iid === a.id)).toBe(true)
    await picker(page).selectOption(b.id)
    await expect(reading(page)).toHaveText(`ID: ${b.id}`)
    await expect.poll(async () => (await calls())[index].aborted).toBe(true)
  } finally {
    release.release()
  }
  await settled.promise
  await expect.poll(() => cancelled).toContain(a.id)
  await expect(reading(page)).toHaveText(`ID: ${b.id}`)
  await expect(step(page, 'Círculos')).toContainText('solo-B')
  await expect(flow(page).getByText(/solo-A/)).toHaveCount(0)

  await page.getByRole('button', { name: 'Proyecto', exact: true }).click()
  const leftAt = reads.length
  await page.clock.runFor(6100)
  expect(reads).toHaveLength(leftAt)
  const projectSelector = page.locator('section')
    .filter({ has: page.getByRole('heading', { name: 'Seleccion proyecto', exact: true }) })
    .locator('label').filter({ has: page.getByText('proyecto activo', { exact: true }) }).locator('select')
  await expect(projectSelector).toHaveCount(1)
  await projectSelector.selectOption(other.id)
  await expect(projectSelector).toHaveValue(other.id)
  await agent(page).click()
  await tab(page, 'agentFlow').click()
  await expect(picker(page)).toHaveValue('')
  await expect(picker(page).locator(`option[value="${b.id}"]`)).toHaveCount(0)
  await expect(reading(page)).toHaveCount(0)

  const stale = flow(page).getByRole('alert').filter({ hasText: 'Datos sin actualizar' })
  for (const [pid, image, runId] of [
    [current.id, b, 'otro-proyecto-e-imagen'],
    [current.id, c, 'solo-otro-proyecto'],
    [other.id, b, 'solo-otra-imagen'],
  ] as const) {
    await picker(page).selectOption('')
    await expect(stale).toHaveCount(0)
    responseC = snapshot(pid, image, { run_id: runId })
    await picker(page).selectOption(c.id)
    await expect(stale, runId).toBeVisible()
    await expect(reading(page), runId).toHaveCount(0)
    await expect(step(page, 'Círculos'), runId).not.toContainText(runId)
  }
  responseC = validC
  await page.clock.runFor(3100)
  await expect(reading(page)).toHaveText(`ID: ${c.id}`)
  await expect(step(page, 'Círculos')).toContainText('solo-C')
  expect(reads.slice(leftAt).every(([pid, iid]) => pid === other.id && iid === c.id)).toBe(true)

  const activeCircle = step(page, 'Círculos')
  const reported = flow(page).getByText('Círculos · En curso (reportado)', { exact: true })
  const lastReading = flow(page).getByText(/^Última lectura:/)
  await expect(activeCircle).toHaveAttribute('aria-current', 'step')
  await expect(reported).toBeVisible()
  await expect(lastReading).toHaveText(/^Última lectura: \S/)
  const readingTime = await lastReading.innerText()
  goOffline = true
  await context.setOffline(true)
  try {
    await page.clock.runFor(3100)
    await expect(stale).toBeVisible()
    await expect(reading(page)).toHaveText(`ID: ${c.id}`)
    await expect(step(page, 'Círculos')).toContainText('solo-C')
    await expect(activeCircle).not.toHaveAttribute('aria-current', 'step')
    await expect(flow(page).getByText(/En curso \(reportado\)/)).toHaveCount(0)
    await expect(flow(page).getByText('Sin actividad reciente reportada', { exact: true })).toBeVisible()
    await expect(lastReading).toHaveText(readingTime)
    expect((await calls()).every(x => !x.activeAtStart)).toBe(true)
    await expect(open(page, 'Círculos')).toBeDisabled()
  } finally {
    await context.setOffline(false)
  }
})

test('Enlaces', async ({ page, request }) => {
  test.setTimeout(55_000)
  page.setDefaultTimeout(6000)
  const current = await project(request)
  const buffer = await tutorial(request)
  const initial = await seedImage(request, current.id, 'inicial.png', buffer, false)
  const target = await seedImage(request, current.id, 'destino.png', buffer)
  expect(target.id).not.toBe(initial.id)

  const maskId = 'qa-linked-mask'
  const runId = 'qa-saved-run'
  const runPath = '/api/agent/runs/' + runId
  const geometry = { x: 10, y: 10, radius_px: 4 }
  const points = [{ x: 8, y: 8 }, { x: 12, y: 8 }, { x: 8, y: 12 }, { x: 12, y: 12 }]
  const run = {
    run_id: runId, image_id: target.id, image_name: target.name, project_id: current.id,
    // PNG IHDR stores width and height at bytes 16 and 20.
    width: buffer.readUInt32BE(16), height: buffer.readUInt32BE(20), created_at: '2026-01-01T00:00:00Z',
    circles: [{ id: '1', ...geometry }, { id: '2', x: 24, y: 24, radius_px: 4 }],
    layers: ['foto', 'mascara', 'suavizada'],
    edge_review: { rules: [], circles: { '1': { geometry, points } } },
  }
  const artifacts = { run_id: runId, mask_id: maskId, circles: 2, counts: { registrados: 1, marcar_bordes: 1 } }
  let hasRun = true
  await page.route(flowPath, route => {
    const query = new URL(route.request().url()).searchParams
    if (query.get('project_id') !== current.id) return route.continue()
    if (query.get('image_id') === initial.id) return route.fulfill({ json: snapshot(current.id, initial) })
    if (query.get('image_id') !== target.id) return route.continue()
    return route.fulfill({ json: snapshot(current.id, target, hasRun ? artifacts : {}) })
  })
  await page.route(/\/api\/agent\/scribble-masks\?/, route => {
    const query = new URL(route.request().url()).searchParams
    const masks = query.get('image_id') === target.id && query.get('project_id') === current.id
      ? [
          { mask_id: 'qa-newer-mask', created_at: '2026-02-01T00:00:00Z', source: 'manual', counts: { fiber: 15, halo: 5, background: 8 } },
          { mask_id: maskId, created_at: run.created_at, source: 'manual', counts: { fiber: 15, halo: 5, background: 8 } },
        ]
      : []
    return route.fulfill({ json: masks })
  })
  await page.route(/\/api\/agent\/runs\?/, route => {
    const query = new URL(route.request().url()).searchParams
    const items = query.get('image_id') === target.id && query.get('project_id') === current.id ? [run] : []
    return route.fulfill({ json: items })
  })
  await page.route('**' + runPath, route => route.fulfill({ json: run }))
  await page.route('**' + runPath + '/layers/**', route => route.fulfill({ contentType: 'image/png', body: buffer }))
  await page.route(/\/api\/agent\/scribble-masks\/(?:qa-linked-mask|qa-newer-mask)\/layers\//, route => route.fulfill({
    contentType: 'image/png', body: buffer,
  }))
  const linesByDestination = {
    Círculos: { kind: 'direct', geometry_id: 'qa-line-circles', start: { x: 16, y: 18 }, end: { x: 26, y: 30 } },
    Cruces: { kind: 'direct', geometry_id: 'qa-line-edges', start: { x: 32, y: 34 }, end: { x: 46, y: 42 } },
  }
  let lineDestination: keyof typeof linesByDestination | undefined
  await page.route(`**/api/diameter-research/agent-editor/${runId}/lines`, route => route.fulfill({
    json: { mask_lines: [], direct_lines: lineDestination ? [linesByDestination[lineDestination]] : [], measurements: {} },
  }))
  await page.route(/\/api\/diameter-research\/points\/load\?/, route => {
    const query = new URL(route.request().url()).searchParams
    return query.get('agent_run') === runId && query.get('image_id') === target.id
      ? route.fulfill({ json: { found: false } })
      : route.continue()
  })
  await page.route('**/api/diameter-research/measurements/summary-by-image', route => route.fulfill({
    json: { items: [initial, target].map(image => ({ image_id: image.id, measurement_count: 1, uncalibrated_count: 1 })), calibrations: {} },
  }))

  const editorImage = () => page.getByRole('combobox', { name: `Imagen de ${current.name}`, exact: true })
  const libraryLoad = (id: string) => page.waitForResponse(res => pathOf(res.url()) === '/api/library/load'
    && res.request().method() === 'POST' && res.request().postDataJSON().image_id === id)
  await enterFlow(page)

  async function chooseFromOtherImage(title: string) {
    const flowTab = tab(page, 'agentFlow')
    if (!(await flowTab.isVisible())) {
      await agent(page).click()
      await page.mouse.move(640, 360)
    }
    if (!(await flow(page).isVisible())) await flowTab.click()
    await expect(flow(page)).toBeVisible()
    await picker(page).selectOption(initial.id)
    await open(page, 'Trazos').click()
    await expect(editorImage()).toHaveValue(initial.id)
    await tab(page, 'agentFlow').click()
    await picker(page).selectOption(target.id)
    await expect(reading(page).locator('code')).toHaveText(target.id)
    await expect(open(page, title)).toBeEnabled()
  }

  await chooseFromOtherImage('Imagen')
  const imageLoad = libraryLoad(target.id)
  await open(page, 'Imagen').click()
  expect((await (await imageLoad).json()).payload.image_id).toBe(target.id)
  await expect(tab(page, 'projectImages')).toHaveClass(/\bactive\b/)
  const photo = page.getByRole('row').filter({ hasText: target.name }).getByTitle('Doble click para ampliar')
  const previewResponse = page.waitForResponse(res => {
    const url = new URL(res.url())
    return url.pathname === '/api/assist-models/dataset/preview' && url.searchParams.get('image_id') === target.id
  })
  await photo.dblclick()
  expect((await previewResponse).ok()).toBe(true)
  await expect(page.getByRole('dialog').getByRole('img', { name: target.name })).toBeVisible()
  await page.getByRole('button', { name: 'Cerrar', exact: true }).click()

  await chooseFromOtherImage('Trazos')
  await open(page, 'Trazos').click()
  await expect(tab(page, 'agentMask')).toHaveClass(/\bactive\b/)
  await expect(editorImage()).toHaveValue(target.id)

  await chooseFromOtherImage('Máscara')
  await open(page, 'Máscara').click()
  await expect(editorImage()).toHaveValue(target.id)
  await expect(page.getByRole('combobox', { name: 'Máscara guardada' })).toHaveValue(maskId)

  const agentPanel = page.locator('[data-tour="workspace-panel-agentMode"]')
  const runStatus = agentPanel.locator('.loco-step-head').filter({ hasText: 'Resultado del agente' })
  const layerRequests: string[] = []
  page.on('response', res => {
    const path = pathOf(res.url())
    if (path.startsWith(runPath + '/layers/')) layerRequests.push(path + ':' + res.status())
  })
  for (const title of ['Círculos', 'Cruces'] as const) {
    await chooseFromOtherImage(title)
    lineDestination = title
    const { start, end } = linesByDestination[title]
    const count = layerRequests.length
    await open(page, title).click()
    await expect(tab(page, 'agentMode')).toHaveClass(/\bactive\b/)
    await expect(editorImage()).toHaveValue(target.id)
    const preview = page.getByRole('img', { name: `Foto de trabajo + Máscara binaria de ${target.name}` })
    await expect(preview).toBeVisible()
    // La foto de la misma ejecución se puede reutilizar desde la caché de Chromium.
    await expect.poll(() => layerRequests.slice(count), { message: title }).toContain(runPath + '/layers/mascara:200')
    await expect.poll(() => layerRequests, { message: title }).toContain(runPath + '/layers/foto:200')
    const layers = preview.locator('image')
    await expect(layers).toHaveCount(2)
    expect(await layers.first().evaluate(img => new URL((img as SVGImageElement).href.baseVal, location.href).pathname))
      .toBe(runPath + '/layers/foto')
    await layers.evaluateAll(async images => Promise.all(images.map(img => (img as SVGImageElement).decode())))
    await expect(runStatus.getByText('listo', { exact: true })).toBeVisible()
    const line = preview.locator('line[data-diameter-line="direct_lines"]'
      + `[x1="${start.x}"][y1="${start.y}"][x2="${end.x}"][y2="${end.y}"]`)
    await expect(line).toBeVisible()
    await expect(tab(page, 'agentMode')).toHaveClass(/\bactive\b/)
    await expect(agentPanel.getByRole('alert')).toHaveCount(0)
  }

  const diameterImage = page.locator('[data-tour="workspace-sidebar-diameter"]').getByText(/^ID imagen:/)
  const mutations: string[] = []
  const recalculated: string[] = []
  const displayedMasks: string[] = []
  await page.route(/\/api\/diameter-research\/(?:agent-editor\/|measurements\/(?:save|register)|points\/(?:update|save)|run(?:\?|$))/, route => {
    if (route.request().method() === 'GET') return route.fallback()
    mutations.push(pathOf(route.request().url()))
    return route.abort()
  })
  // La preparación puede reabrir la última vista de detección con sus capas.
  // Atribuir al enlace únicamente solicitudes iniciadas durante la navegación evaluada.
  let linkUnderTest = ''
  async function finishLink() {
    // Mantener la observación mientras se aplican los efectos de la vista activa.
    await page.evaluate(() => new Promise<void>(resolve =>
      requestAnimationFrame(() => requestAnimationFrame(() => resolve()))))
    await page.waitForLoadState('networkidle', { timeout: 5000 })
    linkUnderTest = ''
  }
  page.on('request', req => {
    const path = pathOf(req.url())
    // El editor muestra /mascara. Para calcular el círculo 2, sin contactos,
    // detectCircleContacts necesita además /suavizada (agentEdges.mjs).
    if (linkUnderTest && path === runPath + '/layers/mascara') displayedMasks.push(linkUnderTest)
    if (linkUnderTest && path === runPath + '/layers/suavizada') recalculated.push(linkUnderTest)
  })

  for (const title of ['Escala', 'Diámetros']) {
    await chooseFromOtherImage(title)
    linkUnderTest = title
    const savedRun = page.waitForResponse(res => pathOf(res.url()) === runPath)
    const savedPoints = page.waitForResponse(res => {
      const url = new URL(res.url())
      return url.pathname === '/api/diameter-research/points/load' && url.searchParams.get('agent_run') === runId
        && url.searchParams.get('image_id') === target.id
    })
    await open(page, title).click()
    expect((await (await savedRun).json()).image_id).toBe(target.id)
    expect((await savedPoints).ok()).toBe(true)
    await expect(tab(page, 'agentDiameter')).toHaveClass(/\bactive\b/)
    await expect(diameterImage).toHaveText(`ID imagen: ${target.id}`)
    await finishLink()
  }
  hasRun = false
  await chooseFromOtherImage('Escala')
  await expect(open(page, 'Diámetros')).toBeDisabled()
  linkUnderTest = 'Escala sin ejecución'
  await open(page, 'Escala').click()
  await expect(tab(page, 'agentDiameter')).toHaveClass(/\bactive\b/)
  await expect(diameterImage).toHaveText(`ID imagen: ${target.id}`)

  await finishLink()
  hasRun = true
  await chooseFromOtherImage('Análisis')
  linkUnderTest = 'Análisis'
  await open(page, 'Análisis').click()
  await expect(tab(page, 'diameterAnalysisSelect')).toHaveClass(/\bactive\b/)
  const analysis = page.locator('[data-tour="workspace-panel-diameterAnalysis"]')
  await expect(analysis.getByRole('row').filter({ hasText: target.name }).getByRole('checkbox')).toBeChecked()
  await expect(analysis.getByRole('row').filter({ hasText: initial.name }).getByRole('checkbox')).not.toBeChecked()
  await expect(analysis.getByText(/^Unidad:/)).toHaveText('Unidad: px')
  await finishLink()
  expect(mutations).toEqual([])
  expect([...new Set(displayedMasks)]).toEqual(['Escala', 'Diámetros'])
  expect(recalculated).toEqual([])
})

test('Buscar y ordenar imágenes del proyecto sin cambiar el pedido', async ({ page, request }) => {
  const current = await project(request)
  const other = await project(request, false)
  await enterFlow(page)
  await expect(flow(page).getByText(`Proyecto: ${current.name}`, { exact: true })).toBeVisible()
  await expect(flow(page).getByRole('status').filter({ hasText: '0 de 0 imágenes' })).toBeVisible()
  await expect(picker(page)).toBeDisabled()
  const buffer = await tutorial(request)
  // La biblioteca deduplica por contenido. Usa el original y una copia del proyecto.
  const two = await seedImage(request, current.id, 'Fibra 2.png', buffer, false)
  const ten = await seedImage(request, current.id, 'Fibra 10.png', buffer)
  const next = await request.get('/tutorial/bad-example.jpg')
  expect(next.ok()).toBe(true)
  const extra = await seedImage(request, current.id, 'Referencia.jpg', await next.body())
  const outside = await seedImage(request, other.id, 'Fibra 3.png', buffer)
  expect(new Set([two.id, ten.id, extra.id, outside.id]).size).toBe(4)
  await enterFlow(page)
  await expect(flow(page).getByText(`Proyecto: ${current.name}`, { exact: true })).toBeVisible()
  const search = flow(page).getByRole('searchbox', { name: 'Buscar imágenes' })
  const order = flow(page).getByRole('combobox', { name: 'Ordenar imágenes' })
  const clear = flow(page).getByRole('button', { name: 'Limpiar búsqueda' })
  const count = flow(page).getByRole('status').filter({ hasText: /de \d+ imágenes/ })
  const options = picker(page).locator('option:not([value=""])')
  const values = () => options.evaluateAll(items => items.map(item => (item as HTMLOptionElement).value))
  await expect(options).toHaveCount(3)
  await expect(search).toBeVisible()
  await expect(order).toHaveValue('original')
  const original = await values()
  expect(new Set(original)).toEqual(new Set([ten.id, two.id, extra.id]))
  await picker(page).selectOption(two.id)
  await expect(reading(page)).toHaveText(`ID: ${two.id}`)
  const prompt = flow(page).getByRole('textbox', { name: 'Copiar pedido para el agente', exact: true })
  const before = await prompt.inputValue()
  expect(before).toContain(JSON.stringify(two.id))
  const writes: string[] = []
  page.on('request', req => {
    if (!['GET', 'HEAD', 'OPTIONS'].includes(req.method())) writes.push(pathOf(req.url()))
  })
  await order.selectOption('asc')
  await expect.poll(values).toEqual([two.id, ten.id, extra.id])
  await order.selectOption('desc')
  await expect.poll(values).toEqual([extra.id, ten.id, two.id])
  await order.selectOption('original')
  await expect.poll(values).toEqual(original)
  await search.fill('  FÍBRA  ')
  await expect(count).toContainText('2 de 3 imágenes')
  await search.fill(ten.id.toUpperCase())
  await expect(count).toHaveText('1 de 3 imágenes')
  await expect.poll(async () => (await values()).sort()).toEqual([ten.id, two.id].sort())
  await expect(picker(page)).toHaveValue(two.id)
  await expect(reading(page)).toHaveText(`ID: ${two.id}`)
  await expect(prompt).toHaveValue(before)
  await expect(picker(page).locator('option:checked')).toContainText('fuera del filtro')
  await search.fill('sin-coincidencias')
  await expect(count).toContainText('0 de 3 imágenes')
  await expect(picker(page)).toHaveValue(two.id)
  await expect(prompt).toHaveValue(before)
  await expect(reading(page)).toHaveText(`ID: ${two.id}`)
  await page.setViewportSize({ width: 390, height: 844 })
  for (const control of [search, order, picker(page), clear]) {
    await expect(control).toBeVisible()
    const rect = await control.boundingBox()
    expect(rect!.x).toBeGreaterThanOrEqual(0)
    expect(rect!.x + rect!.width).toBeLessThanOrEqual(390)
  }
  await clear.press('Enter')
  await expect(search).toBeFocused()
  await expect(search).toHaveValue('')
  await expect(count).toContainText('3 de 3 imágenes')
  await expect.poll(values).toEqual(original)
  await expect(prompt).toHaveValue(before)
  expect(writes).toEqual([])

  await page.setViewportSize({ width: 1280, height: 800 })
  await search.fill('Fibra 10')
  const file = flow(page).getByLabel('Archivo de imagen')
  const upload = flow(page).getByRole('button', { name: 'Cargar imagen', exact: true })
  await file.setInputFiles({ name: 'invalido.png', mimeType: 'image/png', buffer: Buffer.from('inválido') })
  await upload.click()
  await expect(flow(page).getByRole('alert')).toContainText('No se pudo importar')
  await expect(search).toHaveValue('Fibra 10')
  await expect(picker(page)).toHaveValue(two.id)
  // Al reimportar el mismo contenido se selecciona la copia del proyecto.
  await file.setInputFiles({ name: 'Nueva.jpg', mimeType: 'image/jpeg', buffer: await next.body() })
  await upload.click()
  await expect(search).toHaveValue('')
  await expect(count).toContainText('3 de 3 imágenes')
  await expect(picker(page)).toHaveValue(extra.id)
  await expect(picker(page).locator('option:checked')).toHaveText('Nueva.jpg')

  await search.fill('Nueva')
  await page.getByRole('button', { name: 'Proyecto', exact: true }).click()
  const projectSelector = page.locator('section')
    .filter({ has: page.getByRole('heading', { name: 'Seleccion proyecto', exact: true }) })
    .locator('label').filter({ has: page.getByText('proyecto activo', { exact: true }) }).locator('select')
  await projectSelector.selectOption(other.id)
  await expect(projectSelector).toHaveValue(other.id)
  await agent(page).click()
  await tab(page, 'agentFlow').click()
  await expect(search).toHaveValue('')
  await expect.poll(values).toEqual([outside.id])
  await expect(flow(page).getByText('1 de 1 imagen', { exact: true })).toBeVisible()
  await expect(picker(page)).toHaveValue('')
  await expect(prompt).toHaveCount(0)
})

test('Buscar todas las palabras en cualquier orden', async ({ page, request }) => {
  const current = await project(request)
  // Un ID generado por la API también podría contener «12» y cambiar el recuento.
  const twelve = 'Fibra Ázul 12'
  const two = 'Fibra azul 2'
  await page.route(/\/api\/library\/images(?:\?|$)/, route => route.fulfill({ json: {
    ok: true,
    payload: { items: [
      { image_id: 'qa-fibra-alpha', image_name: twelve, project_ids: [current.id] },
      { image_id: 'qa-fibra-beta', image_name: two, project_ids: [current.id] },
    ] },
  } }))
  await enterFlow(page)
  const search = flow(page).getByRole('searchbox', { name: 'Buscar imágenes' })
  const count = flow(page).getByRole('status').filter({ hasText: /de \d+ imágenes/ })
  const option = (name: string) => picker(page).getByRole('option', { name, exact: true })
  await expect(count).toHaveText('2 de 2 imágenes')

  await search.fill('12 azul')
  await expect(count, 'Resultados para 12 azul').toHaveText('1 de 2 imágenes')
  await expect(option(twelve)).toHaveCount(1)
  await expect(option(two)).toHaveCount(0)

  for (const query of ['azul 12', '  12   AZÚL  ']) {
    await search.fill(query)
    await expect(count).toHaveText('1 de 2 imágenes')
    await expect(option(twelve)).toHaveCount(1)
    await expect(option(two)).toHaveCount(0)
  }

  await search.fill('12 inexistente')
  await expect(count).toHaveText('Sin coincidencias · 0 de 2 imágenes')
  await flow(page).getByRole('button', { name: 'Limpiar búsqueda' }).click()
  await expect(search).toHaveValue('')
  await expect(count).toHaveText('2 de 2 imágenes')
  await expect(option(twelve)).toHaveCount(1)
  await expect(option(two)).toHaveCount(1)
})

test('Combinar nombre e ID conserva la selección y el pedido fuera del filtro', async ({ page, request }) => {
  const current = await project(request)
  const other = await request.get('/tutorial/bad-example.jpg')
  expect(other.ok()).toBe(true)
  const two = await seedImage(request, current.id, 'Fibra azul 2.jpg', await other.body())
  const twelve = await seedImage(request, current.id, 'Fibra Ázul 12.png', await tutorial(request))
  await enterFlow(page)
  const panel = flow(page)
  await expect(panel.getByText(`Proyecto: ${current.name}`, { exact: true })).toBeVisible()
  const search = panel.getByRole('searchbox', { name: 'Buscar imágenes' })
  const count = panel.getByRole('status').filter({ hasText: /de \d+ imágenes/ })
  const select = picker(page)
  const options = select.locator('option:not([value=""])')
  await expect(count).toHaveText('2 de 2 imágenes')
  await select.selectOption(twelve.id)
  await expect(reading(page)).toHaveText(`ID: ${twelve.id}`)
  const prompt = panel.getByRole('textbox', { name: 'Copiar pedido para el agente', exact: true })
  const before = await prompt.inputValue()
  expect(before).toContain(JSON.stringify(twelve.id))

  await search.fill(`  ${twelve.id.toLowerCase()}   AZÚL  `)
  await expect(count, 'Combinar ID y nombre').toHaveText('1 de 2 imágenes')
  await expect(options).toHaveText([twelve.name])
  await search.fill(`azul ${two.id}`)
  await expect(count).toHaveText('1 de 2 imágenes')
  await expect(options).toHaveText([`${twelve.name} (fuera del filtro)`, two.name])
  await expect(select).toHaveValue(twelve.id)
  await expect(prompt).toHaveValue(before)

  await search.clear()
  await expect(count).toHaveText('2 de 2 imágenes')
  const order = panel.getByRole('combobox', { name: 'Ordenar imágenes' })
  await order.selectOption('asc')
  await expect(options).toHaveText([two.name, twelve.name])
  await order.selectOption('desc')
  await expect(options).toHaveText([twelve.name, two.name])
  await expect(select).toHaveValue(twelve.id)
  await expect(reading(page)).toHaveText(`ID: ${twelve.id}`)
  await expect(prompt).toHaveValue(before)
})
