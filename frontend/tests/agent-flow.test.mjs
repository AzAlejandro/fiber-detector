import assert from 'node:assert/strict'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { createServer } from 'vite'
import * as agentFlow from '../src/agentFlow.mjs'

test('Flujo del agente is the first tab of the agent group in both modes', async () => {
  const vite = await createServer({
    root: fileURLToPath(new URL('../', import.meta.url)),
    server: { middlewareMode: true, hmr: false, ws: false },
    appType: 'custom',
  })

  try {
    const nav = await vite.ssrLoadModule('/src/components/Navigation.jsx')

    assert.deepEqual(nav.legacyToGroup('agentFlow'), { group: 'agent', tab: 'agentFlow' })
    assert.equal(nav.groupToLegacy('agent', 'agentFlow'), 'agentFlow')

    const agentGroup = nav.GROUPS.find(group => group.key === 'agent')
    assert.equal(agentGroup.tabs[0].key, 'agentFlow')
    assert.equal(agentGroup.tabs[0].label, 'Flujo del agente')
    assert.equal(nav.isAgentGroup('agent'), true)
    assert.equal(nav.groupToLegacy('agent', 'agentMask'), 'workbench')

    for (const agentOnly of [false, true]) {
      const markup = renderToStaticMarkup(
        React.createElement(nav.default, { activeGroup: 'agent', agentOnly }),
      )
      assert.match(markup, /data-tour="sidebar-group-agent"/, `agentOnly=${agentOnly}`)
    }
  } finally {
    await vite.close()
  }
})

test('AgentFlow renders the Flujo del agente heading', async () => {
  const vite = await createServer({
    root: fileURLToPath(new URL('../', import.meta.url)),
    server: { middlewareMode: true, hmr: false, ws: false },
    appType: 'custom',
  })

  try {
    const { default: AgentFlow } = await vite.ssrLoadModule('/src/components/AgentFlow.jsx')
    const markup = renderToStaticMarkup(React.createElement(AgentFlow))
    assert.match(markup, /<h2>Flujo del agente<\/h2>/)
  } finally {
    await vite.close()
  }
})

const imageSnapshot = {
  project_id: 'demo',
  image_id: 'im',
  image: {
    name: 'muestra.png',
    width: 96,
    height: 64,
    overview_url: '/api/agent/images/im/overview',
  },
  saved: {
    scale: null,
    scribbles: {},
    mask_id: null,
    mask_source: null,
    run_id: null,
    circles: 0,
    counts: {},
  },
  activity: null,
}
const runId = 'a'.repeat(32)

function stagesFor(snapshot) {
  assert.equal(typeof agentFlow.stagesFor, 'function', 'missing export: stagesFor')
  return agentFlow.stagesFor(snapshot)
}

test('flow lists all eight stages in order with their workspace destinations', () => {
  const rows = stagesFor(imageSnapshot)
  assert.deepEqual(rows.map(({ id, title, group, tab }) => [id, title, group, tab]), [
    ['image', 'Imagen', 'project', 'projectImages'],
    ['calibration', 'Escala', 'agent', 'agentDiameter'],
    ['scribbles', 'Trazos', 'agent', 'agentMask'],
    ['mask', 'Máscara', 'agent', 'agentMask'],
    ['circles', 'Círculos', 'agent', 'agentMode'],
    ['edges', 'Cruces', 'agent', 'agentMode'],
    ['diameters', 'Diámetros', 'agent', 'agentDiameter'],
    ['analysis', 'Análisis', 'analysis', 'diameterAnalysisSelect'],
  ])
})

test('each stage shows its own saved evidence', () => {
  const rows = stagesFor({
    ...imageSnapshot,
    saved: {
      scale: { valor_por_px: 2, unidad: 'nm' },
      scribbles: { n_fg: 4, n_halo: 2, n_bg: 8 },
      mask_id: 'vieja',
      mask_source: 'scribble',
      run_id: runId,
      circles: 2,
      counts: { registrados: 2 },
    },
  })
  assert.deepEqual(rows.map(({ id, status, detail }) => [id, status, detail]), [
    ['image', 'Guardado', 'muestra.png · 96 × 64 px'],
    ['calibration', 'Guardado', '2 nm/px'],
    ['scribbles', 'Guardado', 'Fibra 4 · Halo 2 · Fondo 8 px'],
    ['mask', 'Guardado', 'Fuente: scribble · ID: vieja'],
    ['circles', 'Guardado', `2 vigentes · Ejecución ${runId}`],
    ['edges', 'Guardado', '2/2 con cruces · 0 pendientes'],
    ['diameters', 'Guardado', '2/2 válidos · 0 para revisar'],
    ['analysis', 'Guardado', '2/2 registrados'],
  ])
  assert.equal(rows.find(row => row.id === 'mask').tab, 'agentMask')
  assert.ok(rows.every(row => row.active === ''))
})

test('reported work coexists with partial progress and rejected diameters', () => {
  const rows = stagesFor({
    ...imageSnapshot,
    saved: {
      ...imageSnapshot.saved,
      mask_source: 'agente',
      run_id: runId,
      circles: 4,
      counts: { marcar_bordes: 1, registrar: 1, registrados: 1, revisar: 1 },
    },
    activity: {
      stage: 'diameters',
      state: 'running',
      inputs: ['contacts'],
      inputs_by_stage: { diameters: ['contacts'] },
    },
  })
  assert.deepEqual(rows.map(({ id, status }) => [id, status]), [
    ['image', 'Guardado'],
    ['calibration', 'Sin escala'],
    ['scribbles', 'Pendiente'],
    ['mask', 'Guardado'],
    ['circles', 'Guardado'],
    ['edges', 'Parcial'],
    ['diameters', 'Para revisar'],
    ['analysis', 'Parcial'],
  ])
  const row = id => rows.find(stage => stage.id === id)
  assert.equal(row('edges').detail, '3/4 con cruces · 1 pendientes')
  assert.equal(row('diameters').detail, '2/4 válidos · 1 para revisar')
  assert.equal(row('diameters').active, 'En curso (reportado)')
  assert.equal(row('analysis').detail, '1/4 registrados')
})

test('detector masks open agentMode and a run with zero circles needs review', () => {
  const rows = stagesFor({
    ...imageSnapshot,
    saved: { ...imageSnapshot.saved, mask_source: 'agente', run_id: runId },
  })
  const row = id => rows.find(stage => stage.id === id)
  const { group, tab, status, detail } = row('mask')
  assert.deepEqual({ group, tab, status, detail }, {
    group: 'agent', tab: 'agentMode', status: 'Guardado', detail: 'Fuente: agente',
  })
  assert.equal(row('circles').status, 'Para revisar')
  assert.equal(row('circles').detail, `0 vigentes · Ejecución ${runId}`)
  for (const id of ['edges', 'diameters', 'analysis']) {
    assert.equal(row(id).status, 'Pendiente', id)
  }
})

test('a null snapshot has no evidence and an uncalibrated image stays in px', () => {
  for (const { id, status, detail, active, inputs } of stagesFor(null)) {
    assert.deepEqual({ status, detail, active, inputs }, {
      status: 'Pendiente', detail: '', active: '', inputs: [],
    }, id)
  }
  const scale = stagesFor(imageSnapshot).find(row => row.id === 'calibration')
  assert.equal(scale.status, 'Sin escala')
  assert.equal(scale.detail, 'Sin escala, los valores quedan en px.')
})

test('only running or failed reports mark their own stage without saving it', () => {
  for (const [state, label] of [
    ['running', 'En curso (reportado)'],
    ['failed', 'Interrumpido (reportado)'],
    ['done', ''],
    [null, ''],
  ]) {
    const rows = stagesFor({
      ...imageSnapshot,
      activity: state === null ? null : {
        stage: 'mask', state, inputs: ['mask'], inputs_by_stage: { mask: ['mask'] },
      },
    })
    const mask = rows.find(row => row.id === 'mask')
    assert.equal(mask.status, 'Pendiente', String(state))
    assert.equal(mask.detail, '', String(state))
    for (const row of rows) {
      assert.equal(row.active, row.id === 'mask' ? label : '', `${state}: ${row.id}`)
    }
  }
})

test('inputs remain attached to the stages that reported them', () => {
  const rows = stagesFor({
    ...imageSnapshot,
    activity: {
      stage: 'diameters',
      state: 'running',
      inputs: ['contacts', 'measurements'],
      inputs_by_stage: {
        image: ['overview', 'crop'],
        calibration: ['scale'],
        scribbles: ['skill', 'targets'],
        mask: ['mask'],
        circles: ['circles'],
        diameters: ['contacts', 'measurements'],
      },
    },
  })
  assert.deepEqual(rows.map(({ id, inputs }) => [id, inputs]), [
    ['image', ['overview', 'crop']],
    ['calibration', ['scale']],
    ['scribbles', ['skill', 'targets']],
    ['mask', ['mask']],
    ['circles', ['circles']],
    ['edges', []],
    ['diameters', ['contacts', 'measurements']],
    ['analysis', []],
  ])
})

test('all nine API input types have Spanish labels', () => {
  assert.equal(typeof agentFlow.inputLabels, 'object', 'missing export: inputLabels')
  assert.deepEqual(agentFlow.inputLabels, {
    overview: 'vista general',
    crop: 'recorte',
    scale: 'escala',
    skill: 'guía de etapa',
    targets: 'objetivos',
    mask: 'máscara',
    circles: 'círculos',
    contacts: 'cruces',
    measurements: 'mediciones',
  })
})

const flowSessionId = 'Session-07'
const flowProjectId = 'Demo-TEM'
const flowImageId = 'Hash-Local-A7'

function flowExport(name) {
  assert.equal(typeof agentFlow[name], 'function', `missing export: ${name}`)
  return agentFlow[name]
}

function flowFile() {
  return new File(['bytes'], 'demo.png', { type: 'image/png' })
}

function assertPromptTarget(prompt) {
  assert.ok(prompt.includes(`"${flowProjectId}"`), 'prompt must include the exact project ID')
  assert.ok(prompt.includes(`"${flowImageId}"`), 'prompt must include the exact saved image ID')
  assert.doesNotMatch(prompt, /demo\.png/i)
  assert.match(prompt, /\bNo la reimportes\b/i)
}

test('import uses the locally saved ID and project', async () => {
  const importForFlow = flowExport('importForFlow')
  const flowPrompt = flowExport('flowPrompt')
  const file = flowFile()
  const posts = []
  const apiForm = async (path, form) => {
    posts.push({ path, form })
    return { payload: { image_id: flowImageId, project_id: flowProjectId } }
  }

  const imageId = await importForFlow(apiForm, flowSessionId, flowProjectId, file)
  assert.equal(imageId, flowImageId)
  assertPromptTarget(flowPrompt(flowProjectId, imageId))

  assert.equal(posts.length, 1)
  const [{ path, form }] = posts
  assert.equal(path, '/api/agent/images/import')
  assert.ok(form instanceof FormData)
  assert.deepEqual([...form.keys()].sort(), ['file', 'project_id', 'session_id'])
  assert.equal(form.get('session_id'), flowSessionId)
  assert.equal(form.get('project_id'), flowProjectId)
  const uploaded = form.get('file')
  assert.ok(uploaded instanceof File)
  assert.equal(uploaded.name, file.name)
  assert.equal(uploaded.type, file.type)
  assert.equal(await uploaded.text(), 'bytes')
})

test('import rejects missing inputs before posting', async t => {
  const importForFlow = flowExport('importForFlow')
  const file = flowFile()
  for (const [missing, sessionId, projectId, upload] of [
    ['project', flowSessionId, undefined, file],
    ['session', undefined, flowProjectId, file],
    ['file', flowSessionId, flowProjectId, undefined],
  ]) {
    await t.test(`missing ${missing}`, async () => {
      let posts = 0
      const apiForm = async () => {
        posts++
        return { payload: { image_id: flowImageId, project_id: flowProjectId } }
      }
      await assert.rejects(
        () => importForFlow(apiForm, sessionId, projectId, upload),
        /Selecciona un proyecto y una imagen/,
      )
      assert.equal(posts, 0)
    })
  }
})

test('import rejects responses that do not confirm the destination and saved ID', async t => {
  const importForFlow = flowExport('importForFlow')
  for (const [name, payload] of [
    ['wrong project', { project_id: 'demo-tem', image_id: flowImageId }],
    ['missing image ID', { project_id: flowProjectId }],
  ]) {
    await t.test(name, async () => {
      let posts = 0
      const apiForm = async () => {
        posts++
        return { payload }
      }
      await assert.rejects(
        () => importForFlow(apiForm, flowSessionId, flowProjectId, flowFile()),
        /LOCO no confirmó el destino de la imagen/,
      )
      assert.equal(posts, 1)
    })
  }
})

test('import propagates the transport error', async () => {
  const importForFlow = flowExport('importForFlow')
  const transportError = new TypeError('Connection closed')
  const apiForm = async () => { throw transportError }
  await assert.rejects(
    () => importForFlow(apiForm, flowSessionId, flowProjectId, flowFile()),
    error => error === transportError,
  )
})

test('library refreshes publish in request order across import confirmation and failures', () => {
  const tracker = flowExport('createLibraryRefreshTracker')()
  const beforeImport = tracker.start()
  assert.equal(tracker.accept(beforeImport), true)
  const lateBeforeImport = tracker.start()
  const reconcileFrom = tracker.afterImport()
  assert.equal(reconcileFrom, lateBeforeImport + 1)
  assert.equal(tracker.accept(lateBeforeImport), false)

  const afterImport = tracker.start()
  assert.equal(afterImport, reconcileFrom)
  // The newer GET fails, so it never calls accept.
  assert.equal(tracker.start(), afterImport + 1)
  assert.equal(tracker.accept(afterImport), true)

  const slow = tracker.start()
  const fast = tracker.start()
  assert.equal(tracker.accept(fast), true)
  assert.equal(tracker.accept(slow), false)
})

test('AgentFlow renders import and copy controls for the active project', async t => {
  const vite = await createServer({
    root: fileURLToPath(new URL('../', import.meta.url)),
    server: { middlewareMode: true, hmr: false, ws: false },
    appType: 'custom',
  })

  try {
    const { default: AgentFlow } = await vite.ssrLoadModule('/src/components/AgentFlow.jsx')
    const render = props => renderToStaticMarkup(React.createElement(AgentFlow, props))
    const project = { project_id: flowProjectId, name: 'Proyecto TEM' }
    const foreignImageId = 'Hash-Other-C1'
    const images = [
      { image_id: 'Hash-Shared-B2', image_name: 'compartida.png', project_ids: ['Other-TEM', flowProjectId] },
      { image_id: flowImageId, image_name: 'demo.png', project_ids: [flowProjectId] },
      { image_id: foreignImageId, image_name: 'ajena.png', project_ids: ['Other-TEM'] },
    ]
    const copyButton = /<button\b([^>]*)>\s*Copiar pedido para el agente\s*<\/button>/
    const copyField = /<textarea\b[^>]*\baria-label="Copiar pedido para el agente"[^>]*>([\s\S]*?)<\/textarea>/

    await t.test('without a project, offers project selection and disables the file input', () => {
      const markup = render({ project: null, images: [] })
      assert.match(markup, /<button\b[^>]*>\s*Elegir proyecto\s*<\/button>/)
      const fileInput = markup.match(/<input\b[^>]*\btype="file"[^>]*>/)
      assert.ok(fileInput, 'expected a file input')
      assert.match(fileInput[0], /\sdisabled(?:\s|=|\/?>)/)
      assert.doesNotMatch(markup, copyButton)
      assert.doesNotMatch(markup, copyField)
    })

    await t.test('offers only project images and enables copying before access is verified', () => {
      const markup = render({ project, images, activeImageId: flowImageId })
      const imageSelect = markup.match(/Imagen guardada\s*<select\b[^>]*>([\s\S]*?)<\/select>/)
      assert.ok(imageSelect, 'expected the saved-image selector')
      const options = [...imageSelect[1].matchAll(/<option\b([^>]*)>/g)]
      const values = options.map(([, attributes]) => attributes.match(/\bvalue="([^"]*)"/)?.[1])
      assert.deepEqual(values.filter(value => value !== '').sort(), [flowImageId, 'Hash-Shared-B2'])

      const button = markup.match(copyButton)
      assert.ok(button, 'expected a copy button for the active project image')
      assert.doesNotMatch(button[1], /\sdisabled(?:\s|=|$)/)
      const field = markup.match(copyField)
      assert.ok(field, 'expected a textarea with the agent prompt')
      assertPromptTarget(field[1].replaceAll('&quot;', '"'))

      const visibleText = markup.replace(copyField, '').replace(/<[^>]+>/g, ' ')
      assert.match(visibleText, /\b(?:verific\w*|comprueb\w*|comprob\w*)\b[^.!?]*\bacceso\b/i)
    })

    await t.test('does not offer to copy when the active image belongs to another project', () => {
      const markup = render({ project, images, activeImageId: foreignImageId })
      assert.doesNotMatch(markup, copyButton)
      assert.doesNotMatch(markup, copyField)
    })
  } finally {
    await vite.close()
  }
})

async function loadInteractiveAgentFlow(component = 'AgentFlow') {
  const { readFile } = await import('node:fs/promises')
  const { compileFunction } = await import('node:vm')
  const { transformWithEsbuild } = await import('vite')
  const source = new URL(`../src/components/${component}.jsx`, import.meta.url)
  const filename = fileURLToPath(source)
  const { code } = await transformWithEsbuild(await readFile(source, 'utf8'), filename, {
    loader: 'jsx',
    format: 'cjs',
    jsx: 'transform',
  })
  const evaluate = compileFunction(code, ['require', 'module'], { filename })

  return (hooks, exportName = 'default', api = {}) => {
    const module = { exports: {} }
    evaluate(id => {
      if (id === 'react') return { ...React, ...hooks }
      if (id === '../agentFlow.mjs') return agentFlow
      if (id === '../api') return api
      if (id === './AgentTargets') return { TargetResult: () => null }
      throw new Error(`Unexpected ${component} dependency: ${id}`)
    }, module)
    return module.exports[exportName]
  }
}

function mountInteractiveAgentFlow(loadComponent, props) {
  // Persist the root's hooks across direct renders. Nested components use React's
  // own hooks when the returned tree is rendered to static markup.
  const slots = []
  let cursor = 0
  let rendering = false
  let dirty = false
  let effects = []

  function useEffect(effect, deps) {
    const index = cursor++
    const previous = slots[index]
    if (!previous || !deps || !previous.deps || deps.length !== previous.deps.length ||
        deps.some((dep, i) => !Object.is(dep, previous.deps[i]))) {
      effects.push(() => {
        previous?.cleanup?.()
        slots[index] = { deps, cleanup: effect() }
      })
    }
  }

  const Component = loadComponent({
    useState(initial) {
      if (!rendering) return React.useState(initial)
      const index = cursor++
      if (!(index in slots)) slots[index] = typeof initial === 'function' ? initial() : initial
      return [slots[index], update => {
        const next = typeof update === 'function' ? update(slots[index]) : update
        if (!Object.is(next, slots[index])) {
          slots[index] = next
          dirty = true
        }
      }]
    },
    useRef(initial) {
      if (!rendering) return React.useRef(initial)
      const index = cursor++
      return slots[index] ??= { current: initial }
    },
    useEffect: (effect, deps) => rendering ? useEffect(effect, deps) : React.useEffect(effect, deps),
    useLayoutEffect: (effect, deps) => rendering ? useEffect(effect, deps) : React.useLayoutEffect(effect, deps),
  })

  function render(overrides = {}, inspectBeforeEffects) {
    props = { ...props, ...overrides }
    for (let pass = 0; pass < 20; pass++) {
      cursor = 0
      effects = []
      dirty = false
      rendering = true
      let tree
      try {
        tree = Component(props)
      } finally {
        rendering = false
      }
      if (pass === 0) inspectBeforeEffects?.(tree)
      for (const effect of effects) effect()
      if (!dirty) return tree
    }
    assert.fail('AgentFlow did not settle')
  }

  render.unmount = () => {
    for (const slot of slots) slot?.cleanup?.()
  }
  return render
}

function findFlowElement(tree, predicate) {
  if (!React.isValidElement(tree)) return undefined
  if (predicate(tree)) return tree
  for (const child of React.Children.toArray(tree.props.children)) {
    const found = findFlowElement(child, predicate)
    if (found) return found
  }
}

const copyActionPattern = /<button\b([^>]*)>Copiar pedido para el agente<\/button>/
const copyFieldPattern = /<textarea\b[^>]*\baria-label="Copiar pedido para el agente"[^>]*>([\s\S]*?)<\/textarea>/
const confirmedPrompt = 'En LOCO, procesa la imagen guardada con ID "confirmed-B" del proyecto "demo". No la reimportes. Lee la guía de LOCO y reporta el avance de cada etapa en Flujo del agente; guarda y verifica en Análisis.'

function assertFlowSelection(tree, selected, expectedOptions) {
  const select = findFlowElement(tree, element => element.type === 'select')
  assert.ok(select, 'expected the saved-image selector')
  const options = React.Children.toArray(select.props.children).map(option => option.props.value)
  assert.deepEqual(options.sort(), ['', ...expectedOptions].sort(), 'saved-image options')
  assert.equal(select.props.value, selected, 'selected saved image')
}

function assertConfirmedOffer(tree) {
  assertFlowSelection(tree, 'confirmed-B', ['A', 'confirmed-B'])
  const markup = renderToStaticMarkup(tree)
  const field = markup.match(copyFieldPattern)
  assert.ok(field, 'expected a copy field for confirmed-B')
  assert.equal(field[1].replaceAll('&quot;', '"'), confirmedPrompt)
  const action = markup.match(copyActionPattern)
  assert.ok(action, 'expected a copy action for confirmed-B')
  assert.doesNotMatch(action[1], /\sdisabled(?:\s|=|$)/)
}

function assertNoImportedOffer(tree) {
  assertFlowSelection(tree, '', ['A'])
  const markup = renderToStaticMarkup(tree)
  assert.doesNotMatch(markup, copyFieldPattern)
  assert.doesNotMatch(markup, copyActionPattern)
}

test('AgentFlow reconciles a confirmed import with the demo library', async t => {
  const loadAgentFlow = await loadInteractiveAgentFlow()
  const project = { project_id: 'demo' }
  const imageA = { image_id: 'A', image_name: 'existing.png', project_ids: ['demo'] }
  const imageB = { image_id: 'confirmed-B', image_name: 'saved.png', project_ids: ['demo'] }
  const foreignB = { ...imageB, project_ids: ['other'] }
  const confirmation = { imageId: 'confirmed-B', reconcileFrom: 3 }

  function startDemo({
    images = [imageA],
    onImport = async () => confirmation,
  } = {}) {
    const render = mountInteractiveAgentFlow(loadAgentFlow, {
      project, images, libraryRequestId: 1, activeImageId: 'A', onImport,
    })
    assertFlowSelection(render(), 'A', ['A'])
    return render
  }

  function startSubmitFile(render, file) {
    const input = findFlowElement(render(), element => element.type === 'input' && element.props.type === 'file')
    assert.ok(input, 'expected the image file input')
    assert.equal(input.props.disabled, false)
    const target = { files: [file], value: file.name }
    input.props.onChange({ target, currentTarget: target })

    const tree = render()
    const submit = findFlowElement(tree, element => element.type === 'button' && element.props.type === 'submit')
    assert.ok(submit, 'expected the import submit button')
    assert.equal(submit.props.disabled, false)
    const form = findFlowElement(tree, element => element.type === 'form')
    return form.props.onSubmit({ preventDefault() {} })
  }

  async function submitFile(render, file, inspectBeforeEffects) {
    await startSubmitFile(render, file)
    return render({}, inspectBeforeEffects)
  }

  for (const [name, refreshedImages] of [
    ['removes B', [imageA]],
    ['reassigns B to other', [imageA, foreignB]],
  ]) {
    await t.test(`retires confirmed-B after the demo library ${name}`, async () => {
      const render = startDemo()
      assertConfirmedOffer(await submitFile(render, flowFile()))
      assertConfirmedOffer(render())
      const refreshed = render({ images: [imageA, imageB], libraryRequestId: 3 })
      assertConfirmedOffer(refreshed)
      const realOption = findFlowElement(refreshed, element => element.type === 'option' && element.props.value === 'confirmed-B')
      assert.equal(realOption?.props.children, 'saved.png')
      assertNoImportedOffer(render({ images: refreshedImages, libraryRequestId: 4 }))
    })
  }

  await t.test('keeps confirmed-B available over an older foreign-only library snapshot', async () => {
    let confirmImport
    const pendingImport = new Promise(resolve => { confirmImport = resolve })
    const render = startDemo({ onImport: () => pendingImport })
    const submission = startSubmitFile(render, flowFile())
    assertFlowSelection(render({ images: [imageA, foreignB], libraryRequestId: 2 }), 'A', ['A'])

    confirmImport(confirmation)
    await submission
    assertConfirmedOffer(render({}, assertConfirmedOffer)) // The refresh is still pending.
    assertConfirmedOffer(render()) // The failed refresh leaves the older snapshot in place.

    const sharedB = { ...imageB, project_ids: ['demo', 'other'] }
    const refreshed = render({ images: [imageA, sharedB], libraryRequestId: 3 }, assertConfirmedOffer)
    assertConfirmedOffer(refreshed)
    const realOption = findFlowElement(refreshed, element => element.type === 'option' && element.props.value === 'confirmed-B')
    assert.equal(realOption?.props.children, 'saved.png')
  })

  await t.test('retires the provisional B when the first pertinent library snapshot lists it only in other', async () => {
    const render = startDemo()
    assertConfirmedOffer(await submitFile(render, flowFile()))
    assertNoImportedOffer(render({ images: [imageA, foreignB], libraryRequestId: 3 }, assertNoImportedOffer))
  })

  await t.test('retires the provisional B when the first refreshed list omits it', async () => {
    const render = startDemo()
    assertConfirmedOffer(await submitFile(render, flowFile()))
    assertConfirmedOffer(render())
    assertNoImportedOffer(render({ images: [imageA], libraryRequestId: 3 }))
  })

  await t.test('keeps confirmed-B until the first library refresh after confirmation', async () => {
    let confirmImport
    const pendingImport = new Promise(resolve => { confirmImport = resolve })
    const render = startDemo({ onImport: () => pendingImport })
    const submission = startSubmitFile(render, flowFile())

    assertFlowSelection(render(), 'A', ['A'])
    assertFlowSelection(render({ images: [imageA], libraryRequestId: 2 }), 'A', ['A'])

    confirmImport(confirmation)
    await submission
    assertConfirmedOffer(render())
    assertConfirmedOffer(render())
    assertNoImportedOffer(render({ images: [imageA], libraryRequestId: 3 }))
  })

  await t.test('keeps confirmed-B when a pre-confirmation snapshot renders with confirmation', async () => {
    const render = startDemo()
    const queuedSnapshot = { images: [imageA], libraryRequestId: 2 }
    await startSubmitFile(render, flowFile())

    assertConfirmedOffer(render(queuedSnapshot, assertConfirmedOffer))
    // A failed GET leaves the displayed snapshot in place.
    assertConfirmedOffer(render())
    assertNoImportedOffer(render({ images: [imageA], libraryRequestId: 4 }, assertNoImportedOffer))
  })

  await t.test('preserves A and the selected file when upload fails', async () => {
    const file = flowFile()
    const calls = []
    const render = startDemo({
      onImport: async (...args) => {
        calls.push(args)
        throw new Error('Connection closed')
      },
    })
    const tree = await submitFile(render, file)
    assertFlowSelection(tree, 'A', ['A'])
    const markup = renderToStaticMarkup(tree)
    assert.match(markup, /<p>demo\.png<\/p>/)
    const alert = findFlowElement(tree, element => element.props.role === 'alert')
    assert.equal(alert?.props.children, 'No se pudo importar: Connection closed')
    const retry = findFlowElement(tree, element => element.type === 'button' && element.props.type === 'submit')
    assert.ok(retry, 'expected to be able to retry the import')
    assert.equal(retry.props.disabled, false)
    const form = findFlowElement(tree, element => element.type === 'form')
    await form.props.onSubmit({ preventDefault() {} })
    assert.deepEqual(calls.map(([, projectId]) => projectId), ['demo', 'demo'])
    for (const [uploadedFile] of calls) assert.equal(uploadedFile, file)
  })
})

function deferred() {
  let resolve, reject
  const promise = new Promise((yes, no) => { resolve = yes; reject = no })
  return { promise, resolve, reject }
}

const settleFlow = () => new Promise(resolve => setImmediate(resolve))

test('polling waits for retained reads and drops a late completion after stop', async () => {
  const start = flowExport('startFlowPolling')
  for (const finish of ['resolve', 'reject']) {
    const pending = deferred()
    const calls = []
    const stop = start({
      read: () => { calls.push('read'); return pending.promise },
      accept: () => calls.push('accept'),
      fail: () => calls.push('fail'),
      schedule: () => calls.push('schedule'),
    })
    await settleFlow()
    assert.deepEqual(calls, ['read'], 'no timer or second read while a request is pending')
    stop()
    pending[finish](new Error('late'))
    await settleFlow()
    assert.deepEqual(calls, ['read'], 'no acceptance, error or timer after cleanup')
  }
})

test('polling schedules retry 3000 ms after rejection and cancels a pending timer', async () => {
  const start = flowExport('startFlowPolling')
  const events = []
  const timers = new Map()
  const stop = start({
    read: async () => {
      if (!events.length) throw new Error('offline')
      return 'snapshot'
    },
    fail: error => events.push(error.message),
    accept: value => events.push(value),
    schedule: (fn, delay) => {
      assert.equal(delay, 3000)
      const key = Symbol()
      timers.set(key, fn)
      return key
    },
    cancel: key => timers.delete(key),
  })
  await settleFlow()
  assert.deepEqual(events, ['offline'])
  assert.equal(timers.size, 1)
  const [[id, retry]] = timers
  timers.delete(id)
  retry()
  await settleFlow()
  assert.deepEqual(events, ['offline', 'snapshot'])
  assert.equal(timers.size, 1)
  stop()
  assert.equal(timers.size, 0)
})

async function withFlowModules(check) {
  const vite = await createServer({
    root: fileURLToPath(new URL('../', import.meta.url)),
    server: { middlewareMode: true, hmr: false, ws: false },
    appType: 'custom',
  })
  try {
    const flow = await vite.ssrLoadModule('/src/components/AgentFlow.jsx')
    const api = await vite.ssrLoadModule('/src/api.js')
    return await check(flow, api)
  } finally {
    await vite.close()
  }
}

test('FlowProgress SSR exposes eight ordered stages and the initial announcement', async () => {
  await withFlowModules(({ FlowProgress }) => {
    assert.equal(typeof FlowProgress, 'function', 'missing export: FlowProgress')
    const markup = renderToStaticMarkup(React.createElement(FlowProgress, { projectId: 'demo', imageId: '' }))
    assert.equal((markup.match(/<li(?:\s|>)/g) ?? []).length, 8)
    assert.match(markup, /<ol\b/)
    assert.match(markup, /cuatro contactos/)
    assert.match(markup, /role="status"[^>]*>Sin actividad reciente reportada/)
    assert.doesNotMatch(markup, /aria-current|<img\b|role="alert"/)
  })
})

const progressProject = 'Demo + TEM'
const progressImage = 'Hash-A7'
const progressSnapshot = {
  ...imageSnapshot,
  project_id: progressProject,
  image_id: progressImage,
  image: { ...imageSnapshot.image, overview_url: '/api/agent/images/Hash-A7/overview' },
  activity: {
    stage: 'mask', state: 'running', inputs: ['mask', 'crop'],
    inputs_by_stage: { image: ['overview'], mask: ['mask', 'crop'] },
  },
}

function flowMockTransport(t) {
  const requests = []
  t.mock.method(globalThis, 'fetch', (url, options) => {
    const request = { ...deferred(), url: new URL(url, 'http://localhost'), options }
    requests.push(request)
    return request.promise
  })
  t.mock.timers.enable({ apis: ['setTimeout'] })
  return requests
}

function resolveFlow(request, snapshot = progressSnapshot) {
  request.resolve(new Response(JSON.stringify(snapshot)))
  return settleFlow()
}

function mountProgress(load, api, props) {
  const FlowProgress = load({}, 'FlowProgress', api)
  assert.equal(typeof FlowProgress, 'function', 'missing interactive FlowProgress')
  let rendered, key
  function render(overrides, inspectBeforeEffects) {
    props = { ...props, ...overrides }
    const scope = FlowProgress(props)
    if (scope.key !== key) {
      rendered?.unmount()
      key = scope.key
      rendered = mountInteractiveAgentFlow(hooks => load(hooks, 'FlowProgress', api)(scope.props).type, scope.props)
    }
    return rendered(scope.props, inspectBeforeEffects)
  }
  render.unmount = () => rendered?.unmount()
  return render
}

function flowButton(tree, name) {
  const button = findFlowElement(tree, element =>
    element.type === 'button' && React.Children.toArray(element.props.children).join('') === name)
  assert.ok(button, `expected button: ${name}`)
  return button.props
}

function assertNoPreviousReading(tree) {
  const markup = renderToStaticMarkup(tree)
  assert.doesNotMatch(markup, /Última lectura|aria-current|role="alert"|<img\b|En curso/)
}

test('FlowProgress uses compact scoped GETs, serial retry, stable announcements and stale evidence', async t => {
  await withFlowModules(async (flow, api) => {
    assert.equal(typeof flow.FlowProgress, 'function', 'missing interactive FlowProgress')
    const load = await loadInteractiveAgentFlow()
    const requests = flowMockTransport(t)
    const render = mountProgress(load, api, { projectId: progressProject, imageId: '', onOpenStage() {} })
    try {
      render()
      assert.equal(requests.length, 0, 'request requires both IDs')
      render({ imageId: progressImage })
      assert.equal(requests.length, 1, 'request starts immediately')
      const [{ url, options }] = requests
      assert.equal(url.pathname, '/api/agent/flow')
      assert.deepEqual([...url.searchParams], [['project_id', progressProject], ['image_id', progressImage]])
      assert.equal(options.cache, 'no-store')
      assert.ok(options.signal instanceof AbortSignal)
      t.mock.timers.tick(12000)
      assert.equal(requests.length, 1, 'retained fetch must not overlap')

      await resolveFlow(requests[0])
      const fresh = renderToStaticMarkup(render())
      assert.match(fresh, /<img[^>]*src="[^"]*\/api\/agent\/images\/Hash-A7\/overview"[^>]*alt="Vista general de la imagen de trabajo"/)
      assert.match(fresh, /<code>Hash-A7<\/code>/)
      assert.match(fresh, /aria-current="step"/)
      assert.match(fresh, /role="status"[^>]*>Máscara[^<]*En curso \(reportado\)[^<]*máscara, recorte/)
      assert.match(fresh, /<\/p><ol\b/)
      const announcement = markup => markup.match(/<p role="status"[^>]*>[^<]*<\/p>/)?.[0]
      t.mock.timers.tick(2999)
      assert.equal(requests.length, 1)
      t.mock.timers.tick(1)
      await resolveFlow(requests[1])
      const identical = renderToStaticMarkup(render())
      assert.equal(announcement(identical), announcement(fresh))
      assert.equal(identical.match(/<img[^>]*>/)?.[0], fresh.match(/<img[^>]*>/)?.[0])

      t.mock.timers.tick(3000)
      requests[2].reject(new Error('offline'))
      await settleFlow()
      const staleTree = render()
      const stale = renderToStaticMarkup(staleTree)
      assert.match(stale, /role="alert"[^>]*>Datos sin actualizar/)
      assert.match(stale, /Última lectura/)
      assert.ok(stale.includes(progressSnapshot.image.name))
      assert.doesNotMatch(stale, /aria-current|En curso|El agente reportó|Últimos insumos|máscara, recorte/)
      assert.equal(flowButton(staleTree, 'Abrir Escala').disabled, true)
      t.mock.timers.tick(2999)
      assert.equal(requests.length, 3)
      t.mock.timers.tick(1)
      await resolveFlow(requests[3], { ...progressSnapshot, activity: { ...progressSnapshot.activity, state: 'done' } })
      const done = renderToStaticMarkup(render())
      assert.match(done, /Últimos insumos reportados/)
      assert.match(done, /máscara, recorte/)
      assert.match(done, /Pendiente/)
      assert.doesNotMatch(done, /aria-current|En curso|role="alert"/)

      t.mock.timers.tick(3000)
      await resolveFlow(requests[4], { ...progressSnapshot, activity: { ...progressSnapshot.activity, state: 'failed' } })
      const failed = renderToStaticMarkup(render())
      assert.match(failed, /role="status"[^>]*>Máscara[^<]*Interrumpido \(reportado\)/)
      assert.doesNotMatch(failed, /aria-current|En curso/)
      t.mock.timers.tick(3000)
      await resolveFlow(requests[5], { ...progressSnapshot, activity: null })
      assert.match(renderToStaticMarkup(render()), /Sin actividad reciente reportada/)
    } finally {
      render.unmount()
    }
  })
})

test('FlowProgress clears scope immediately and rejects contradictory and late responses', async t => {
  await withFlowModules(async (flow, api) => {
    assert.equal(typeof flow.FlowProgress, 'function', 'missing interactive FlowProgress')
    const load = await loadInteractiveAgentFlow()
    const requests = flowMockTransport(t)
    const render = mountProgress(load, api, { projectId: progressProject, imageId: progressImage })
    try {
      render()
      await resolveFlow(requests[0])
      assert.match(renderToStaticMarkup(render()), /Última lectura/)
      t.mock.timers.tick(3000)

      const assertCleared = tree => {
        assertNoPreviousReading(tree)
        assert.ok(!renderToStaticMarkup(tree).includes(progressSnapshot.image.name))
      }
      assertCleared(render({ projectId: 'Otro' }, assertCleared))
      assert.equal(requests[1].options.signal.aborted, true, 'changing only project aborts the prior scope')
      await resolveFlow(requests[1])
      assertCleared(render())
      await resolveFlow(requests[2])
      const mismatch = renderToStaticMarkup(render())
      assert.match(mismatch, /role="alert"[^>]*>Datos sin actualizar/)
      assert.doesNotMatch(mismatch, /Última lectura|<img\b|aria-current/)

      assertCleared(render({ imageId: 'Hash-B' }, assertCleared))
      assert.equal(requests[2].options.signal.aborted, true)
      await resolveFlow(requests[3], { ...progressSnapshot, project_id: 'Otro' })
      assert.match(renderToStaticMarkup(render()), /role="alert"[^>]*>Datos sin actualizar/)
      t.mock.timers.tick(3000)
      assert.equal(requests.length, 5, 'only the current scope retries')
      render.unmount()
      assert.equal(requests[4].options.signal.aborted, true)
      await resolveFlow(requests[4], { ...progressSnapshot, project_id: 'Otro', image_id: 'Hash-B' })
      t.mock.timers.tick(9000)
      assert.equal(requests.length, 5, 'a late response after unmount does not reschedule')
    } finally {
      render.unmount()
    }
  })
})

test('AgentFlow passes the optional stage action and keeps its errors independent of polling', async t => {
  await withFlowModules(async (flow, api) => {
    assert.equal(typeof flow.FlowProgress, 'function', 'missing interactive FlowProgress')
    const load = await loadInteractiveAgentFlow()
    const requests = flowMockTransport(t)
    const action = deferred()
    const calls = []
    const onOpenStage = (...args) => { calls.push(args); return action.promise }
    const parent = mountInteractiveAgentFlow(hooks => load(hooks, 'default', api), {
      project: { project_id: progressProject },
      images: [{ image_id: progressImage, image_name: 'saved.png', project_ids: [progressProject] }],
      activeImageId: progressImage, onOpenStage,
    })
    const progress = findFlowElement(parent(), element => element.props.onOpenStage === onOpenStage)
    assert.ok(progress, 'AgentFlow passes the stage callback to its progress view')
    assert.equal(progress.props.projectId, progressProject)
    assert.equal(progress.props.imageId, progressImage)
    const renderChild = mountProgress(load, api, progress.props)
    function render(overrides) {
      const latest = findFlowElement(parent(), element => element.props.onOpenStage === onOpenStage)
      return renderChild({ ...latest.props, ...overrides })
    }
    render.unmount = renderChild.unmount
    try {
      assert.equal(flowButton(render(), 'Abrir Escala').disabled, true)
      await resolveFlow(requests[0])
      const tree = render()
      assert.equal(flowButton(render({ onOpenStage: undefined }), 'Abrir Escala').disabled, true)
      render({ onOpenStage })
      const scale = flowButton(tree, 'Abrir Escala')
      assert.equal(scale.disabled, false)
      assert.equal(flowButton(tree, 'Abrir Diámetros').disabled, true)
      assert.equal(flowButton(tree, 'Abrir Análisis').disabled, true)
      const opening = scale.onClick()
      assert.equal(flowButton(render(), 'Abrir Escala').disabled, true)
      await scale.onClick()
      assert.equal(calls.length, 1)
      assert.equal(calls[0][0].id, 'calibration')
      assert.deepEqual(calls[0][1], progressSnapshot)

      action.reject(new Error('action failed'))
      await opening
      assert.match(renderToStaticMarkup(render()), /role="alert"[^>]*>No se pudo abrir la etapa Escala/)
      t.mock.timers.tick(3000)
      requests[1].reject(new Error('offline'))
      await settleFlow()
      const both = renderToStaticMarkup(render())
      assert.match(both, /role="alert"[^>]*>Datos sin actualizar/)
      assert.match(both, /role="alert"[^>]*>No se pudo abrir la etapa Escala/)

      t.mock.timers.tick(3000)
      await resolveFlow(requests[2], {
        ...progressSnapshot, saved: { ...progressSnapshot.saved, run_id: 'run-1', circles: 1, counts: { registrados: 1 } },
      })
      const recovered = render()
      assert.equal(flowButton(recovered, 'Abrir Diámetros').disabled, false)
      assert.equal(flowButton(recovered, 'Abrir Análisis').disabled, false)
      const markup = renderToStaticMarkup(recovered)
      assert.match(markup, /role="alert"[^>]*>No se pudo abrir la etapa Escala/)
      assert.doesNotMatch(markup, /Datos sin actualizar/)
    } finally {
      render.unmount()
    }
  })
})

test('agentSetup produces native stdio recipes only for supported desktops', () => {
  const setup = flowExport('agentSetup')
  const windows = { desktop: true, platform: 'win32' }
  const mac = { desktop: true, platform: 'darwin' }
  const prefix = "$app = Join-Path $env:LOCALAPPDATA 'Programs\\LOCO Detector'\n"
  assert.equal(setup(windows, 'hermes'), prefix +
    'hermes mcp add loco --command "$app\\runtime\\python.exe" --args "$app\\launch.py" mcp')
  assert.equal(setup(windows, 'codex'), prefix +
    'codex mcp add loco -- "$app\\runtime\\python.exe" "$app\\launch.py" mcp')
  assert.equal(setup(mac, 'hermes'),
    'hermes mcp add loco --command "$HOME/Applications/LOCO.app/Contents/MacOS/LOCO" --args mcp')
  assert.equal(setup(mac, 'codex'),
    'codex mcp add loco -- "$HOME/Applications/LOCO.app/Contents/MacOS/LOCO" mcp')
  assert.equal(setup(windows, 'other'), prefix +
    'Transporte: stdio\nComando: "$app\\runtime\\python.exe"\nArgumentos: "$app\\launch.py" mcp')
  assert.match(setup(mac, 'other'), /^Transporte: stdio\nComando: .*\/LOCO\x22\nArgumentos: mcp$/)
  assert.equal(setup({ ...windows, desktop: false }, 'hermes'), '')
  assert.equal(setup({ desktop: true, platform: 'linux' }, 'codex'), '')
  assert.equal(setup(mac, 'unknown'), '')
})

test('AgentConnectionGuide SSR offers the three clients and starts unverified', async () => {
  await withFlowModules(({ AgentConnectionGuide, default: AgentFlow }) => {
    assert.equal(typeof AgentConnectionGuide, 'function', 'missing export: AgentConnectionGuide')
    for (const Component of [AgentConnectionGuide, AgentFlow]) {
      const markup = renderToStaticMarkup(React.createElement(Component))
      assert.match(markup, /Agente sin verificar/)
      assert.match(markup, /value="hermes" selected="">Hermes/)
      assert.match(markup, /value="codex">Codex/)
      assert.match(markup, /value="other">Otro cliente local/)
      assert.doesNotMatch(markup, /Conector verificado/)
    }
  })
})

async function withConnectionGuide(t, check) {
  await withFlowModules(async (flow, api) => {
    assert.equal(typeof flow.AgentConnectionGuide, 'function', 'missing interactive AgentConnectionGuide')
    const load = await loadInteractiveAgentFlow()
    const requests = flowMockTransport(t)
    const render = mountInteractiveAgentFlow(hooks => load(hooks, 'AgentConnectionGuide', api))
    const click = name => flowButton(render(), name).onClick()
    const select = value => findFlowElement(render(), el => el.type === 'select').props.onChange({ target: { value } })
    const markup = () => renderToStaticMarkup(render())
    const reply = (index, payload, status = 200) => {
      requests[index].resolve(new Response(JSON.stringify(payload), { status }))
      return settleFlow()
    }
    try {
      await check({ render, requests, click, select, markup, reply, api })
    } finally {
      render.unmount()
      t.mock.timers.reset()
      t.mock.restoreAll()
    }
  })
}

const connectionStatus = {
  ready: true, desktop: false, platform: 'linux', version: '1.3.0', active_project_id: 'demo',
  agent_model: 'gpt-6.2-sol',
}
const firstCheck = 'a'.repeat(32)
const nextCheck = 'b'.repeat(32)

test('connection guide checks the engine, creates a test and reads its result only by GET', async t => {
  await withConnectionGuide(t, async ({ requests, click, markup, reply, api }) => {
    assert.doesNotMatch(markup(), /Generar prueba/)
    assert.equal(requests.length, 0)
    void click('Comprobar motor')
    assert.equal(requests[0].url.pathname, '/api/agent/connection')
    assert.equal(requests[0].options?.method ?? 'GET', 'GET')
    requests[0].reject(new Error('offline'))
    await settleFlow()
    assert.match(markup(), /No se pudo comprobar el motor/)
    void click('Comprobar motor')
    await reply(1, { ...connectionStatus, ready: false })
    assert.match(markup(), /faltan las guías de LOCO/)
    assert.doesNotMatch(markup(), /Generar prueba/)
    void click('Comprobar motor')
    await reply(2, connectionStatus)
    assert.match(markup(), /Motor disponible · versión 1\.3\.0 · proyecto demo/)
    assert.match(markup(), /Agente sin verificar/)
    assert.match(markup(), /Usa un agente que pueda acceder a la API de esta instancia/)
    assert.doesNotMatch(markup(), /python\.exe|mcp add/)

    void click('Generar prueba')
    assert.equal(requests[3].url.pathname, '/api/agent/flow/check')
    assert.equal(requests[3].options.method, 'POST')
    assert.deepEqual(JSON.parse(requests[3].options.body), {})
    await reply(3, { code: firstCheck }, 201)
    const prompt = markup()
    for (const [method, path] of [
      ['GET', '/api/agent/connection'], ['POST', '/api/agent/flow/check/' + firstCheck],
      ['GET', '/api/agent/guide'],
    ]) {
      assert.ok(prompt.includes(method + ' ' + api.API_BASE + path), path)
    }
    assert.equal(requests[4].url.pathname, '/api/agent/flow/check/' + firstCheck)
    assert.equal(requests[4].options.method ?? 'GET', 'GET')
    assert.equal(requests[4].options.cache, 'no-store')
    t.mock.timers.tick(9000)
    assert.equal(requests.length, 5, 'a retained read does not overlap with a scheduled read')
    requests[4].reject(new Error('offline'))
    await settleFlow()
    assert.match(markup(), /No se pudo leer la respuesta/)
    assert.ok(markup().includes(firstCheck), 'network failure preserves the challenge')
    click('Verificar respuesta')
    markup()
    await reply(5, { verified: false })
    assert.match(markup(), /Agente sin verificar/)
    assert.doesNotMatch(markup(), /No se pudo leer la respuesta/)
    t.mock.timers.tick(3000)
    await reply(6, { verified: true })
    assert.match(markup(), /Conector verificado en esta sesión/)
    assert.match(markup(), /Modelo configurado para nuevos agentes.*gpt-6\.2-sol/)
    assert.ok(!markup().includes(firstCheck))
    t.mock.timers.tick(9000)
    assert.deepEqual(requests.slice(4).map(item => item.options.method ?? 'GET'), ['GET', 'GET', 'GET'])
  })
})

test('connection guide drops readings superseded by refresh or regeneration and handles expiry', async t => {
  await withConnectionGuide(t, async ({ requests, click, markup, reply }) => {
    void click('Comprobar motor')
    await reply(0, { ...connectionStatus, desktop: true, platform: 'win32' })
    assert.match(markup(), /hermes mcp add loco/)
    assert.match(markup(), /hermes mcp test loco/)
    void click('Generar prueba')
    await reply(1, { code: firstCheck }, 201)
    assert.match(markup(), /mcp_loco_conexion_loco.*mcp_loco_guia_loco/)
    assert.match(markup(), /No cargues una imagen/)
    click('Verificar respuesta')
    assert.equal(requests[2].options.signal.aborted, true)
    markup()
    await reply(2, { verified: true })
    assert.match(markup(), /Agente sin verificar/)
    await reply(3, { detail: 'expired' }, 404)
    assert.match(markup(), /La prueba venció. Genera otra./)
    assert.ok(!markup().includes(firstCheck))
    t.mock.timers.tick(9000)
    assert.equal(requests.length, 4)
    void click('Generar prueba')
    await reply(4, { code: firstCheck }, 201)
    markup()
    void click('Generar prueba')
    assert.equal(requests[5].options.signal.aborted, true)
    await reply(5, { verified: true })
    assert.match(markup(), /Agente sin verificar/)
    await reply(6, { code: nextCheck }, 201)
    assert.ok(markup().includes(nextCheck))
    assert.ok(!markup().includes(firstCheck))
  })
})

test('connection guide discards retained GET and POST responses after client change or unmount', async t => {
  await withConnectionGuide(t, async ({ render, requests, click, select, markup, reply }) => {
    void click('Comprobar motor')
    await reply(0, { ...connectionStatus, desktop: true, platform: 'darwin' })
    void click('Generar prueba')
    select('codex')
    await reply(1, { code: firstCheck }, 201)
    assert.match(markup(), /codex mcp add loco/)
    assert.ok(!markup().includes(firstCheck))
    assert.equal(requests.length, 2)

    void click('Generar prueba')
    await reply(2, { code: nextCheck }, 201)
    assert.ok(markup().includes(nextCheck))
    select('other')
    assert.equal(requests[3].options.signal.aborted, true)
    await reply(3, { verified: true })
    assert.match(markup(), /Agente sin verificar/)
    assert.match(markup(), /Transporte: stdio/)
    assert.ok(!markup().includes(nextCheck))

    void click('Generar prueba')
    await reply(4, { code: firstCheck }, 201)
    markup()
    render.unmount()
    assert.equal(requests[5].options.signal.aborted, true)
    await reply(5, { verified: true })
    t.mock.timers.tick(9000)
    assert.equal(requests.length, 6)
  })

  await withConnectionGuide(t, async ({ render, requests, click, markup, reply }) => {
    void click('Comprobar motor')
    await reply(0, connectionStatus)
    void click('Generar prueba')
    render.unmount()
    await reply(1, { code: firstCheck }, 201)
    assert.ok(!markup().includes(firstCheck), 'a late POST cannot restore the code')
    t.mock.timers.tick(9000)
    assert.equal(requests.length, 2)
  })
})

function connectionField(tree, type, name) {
  const label = findFlowElement(tree, el =>
    el.type === 'label' && React.Children.toArray(el.props.children).includes(name))
  const field = findFlowElement(label, el => el.type === type)
  assert.ok(field, `expected labeled ${type}: ${name}`)
  return field.props
}

function changeConnectionField(render, type, name, value) {
  connectionField(render(), type, name).onChange({ target: { value } })
}

const desktopStatus = platform => ({ ...connectionStatus, desktop: true, platform })
const clientApi = 'https://loco.example.test:8443'

test('desktop connection defaults to MCP on Windows and macOS', async t => {
  for (const platform of ['win32', 'darwin']) {
    await withConnectionGuide(t, async ({ render, click, markup, reply }) => {
      void click('Comprobar motor')
      await reply(0, desktopStatus(platform))
      assert.equal(connectionField(render(), 'select', 'Método de conexión').value, 'mcp')
      assert.match(markup(), /hermes mcp add loco/)
      assert.match(markup(), /chat sin acceso local/)
      assert.doesNotMatch(markup(), /URL de la API/)
      void click('Generar prueba')
      await reply(1, { code: firstCheck }, 201)
      assert.match(markup(), /mcp_loco_conexion_loco.*mcp_loco_guia_loco/)
    })
  }
})

test('desktop connection API request is text for the client while LOCO polls its own origin', async t => {
  await withConnectionGuide(t, async ({ render, requests, click, markup, reply }) => {
    void click('Comprobar motor')
    await reply(0, desktopStatus('win32'))
    changeConnectionField(render, 'select', 'Método de conexión', 'api')
    const apiBase = clientApi + '/loco'
    changeConnectionField(render, 'input', 'URL de la API', apiBase + '/')
    assert.equal(requests.length, 1, 'editing the API address makes no request')
    assert.doesNotMatch(markup(), /mcp add|<a\b/)
    void click('Generar prueba')
    await reply(1, { code: firstCheck }, 201)
    const copy = findFlowElement(render(), el => el.props.label === 'Copiar prueba para el agente')
    assert.deepEqual(copy?.props.text.split('\n'), [
      'Desde este cliente, comprueba la conexión.',
      `GET ${apiBase}/api/agent/connection`,
      'Si el GET no devuelve ready=true, detente sin hacer el POST ni el GET de la guía.',
      'Solo si ready=true en esa respuesta, confirma sin credenciales.',
      `POST ${apiBase}/api/agent/flow/check/${firstCheck}`,
      'Después de confirmar, consulta la guía.',
      `GET ${apiBase}/api/agent/guide`,
      'No cargues una imagen.',
    ], 'the copied instructions must gate the confirmation and guide on readiness')
    assert.deepEqual(requests.map(({ url, options }) => [url.origin, options?.method ?? 'GET', url.pathname]), [
      [requests[0].url.origin, 'GET', '/api/agent/connection'],
      [requests[0].url.origin, 'POST', '/api/agent/flow/check'],
      [requests[0].url.origin, 'GET', '/api/agent/flow/check/' + firstCheck],
    ])
    assert.notEqual(requests[0].url.origin, clientApi)
  })
})

test('desktop connection rejects an invalid API URL without creating a challenge', async t => {
  await withConnectionGuide(t, async ({ render, requests, click, markup, reply }) => {
    void click('Comprobar motor')
    await reply(0, desktopStatus('darwin'))
    changeConnectionField(render, 'select', 'Método de conexión', 'api')
    assert.equal(connectionField(render(), 'input', 'URL de la API').value, '')
    for (const url of ['', 'loco.example.test', '//loco.example.test', 'https:///loco.example.test',
      'https://', 'ftp://loco.example.test', 'https://user@loco.example.test', 'https://@loco.example.test',
      clientApi + '?', clientApi + '#', clientApi + '/?mode=test', clientApi + '/#guide']) {
      changeConnectionField(render, 'input', 'URL de la API', url)
      const generate = flowButton(render(), 'Generar prueba')
      assert.equal(generate.disabled, true, JSON.stringify(url))
      void generate.onClick()
      assert.doesNotMatch(markup(), /Copiar prueba para el agente/)
      assert.equal(requests.length, 1)
    }
  })
})

test('desktop connection discards late challenges and readings after method or URL changes', async t => {
  await withConnectionGuide(t, async ({ render, requests, click, markup, reply }) => {
    void click('Comprobar motor')
    await reply(0, desktopStatus('darwin'))
    void click('Generar prueba')
    changeConnectionField(render, 'select', 'Método de conexión', 'api')
    changeConnectionField(render, 'input', 'URL de la API', clientApi)
    await reply(1, { code: firstCheck }, 201)
    assert.doesNotMatch(markup(), /Copiar prueba para el agente/)
    assert.equal(requests.length, 2)

    void click('Generar prueba')
    await reply(2, { code: nextCheck }, 201)
    assert.ok(markup().includes(nextCheck))
    changeConnectionField(render, 'input', 'URL de la API', 'http://other.example.test')
    assert.equal(requests[3].options.signal.aborted, true)
    await reply(3, { verified: true })
    assert.match(markup(), /Agente sin verificar/)
    assert.doesNotMatch(markup(), /Copiar prueba para el agente/)
    t.mock.timers.tick(9000)
    assert.equal(requests.length, 4)

    void click('Generar prueba')
    await reply(4, { code: firstCheck }, 201)
    assert.match(markup(), /GET http:\/\/other\.example\.test\/api\/agent\/connection/)
    await reply(5, { verified: true })
    assert.match(markup(), /Conector verificado/)
    changeConnectionField(render, 'select', 'Método de conexión', 'mcp')
    assert.match(markup(), /Agente sin verificar/)
    assert.doesNotMatch(markup(), /Copiar prueba para el agente/)
  })
})

async function appActions(names, bindings) {
  const { readFile } = await import('node:fs/promises')
  const { compileFunction } = await import('node:vm')
  const source = await readFile(new URL('../src/App.jsx', import.meta.url), 'utf8')
  const actions = names.map(name => {
    const match = source.match(new RegExp(`^  (?:async )?function ${name}\\([^]*?^  \\}$`, 'm'))
    assert.ok(match, `missing App action: ${name}`)
    return match[0]
  })
  return compileFunction(`${actions.join('\n')}\nreturn { ${names.join(', ')} }`, Object.keys(bindings))(...Object.values(bindings))
}

test('Corte 10.1 rejects foreign or missing flow targets', () => {
  const assertTarget = flowExport('assertFlowTarget')
  assert.equal(assertTarget(imageSnapshot, 'demo'), 'im')
  assert.throws(() => assertTarget(imageSnapshot, 'otro'), /proyecto o imagen/)
  assert.throws(() => assertTarget({ project_id: 'demo' }, 'demo'), /proyecto o imagen/)
  assert.throws(() => assertTarget({ image_id: 'im' }, ''), /proyecto o imagen/)
})

test('Corte 10.1 uses the exact linked mask and reports a missing link', () => {
  const select = flowExport('selectFlowMask')
  const masks = [{ mask_id: 'latest' }, { mask_id: 'linked' }]
  assert.equal(select(masks, 'linked'), 'linked')
  assert.equal(select(masks, ''), 'latest')
  assert.throws(() => select(masks, 'missing'), /máscara enlazada/i)
})

test('Corte 10.1 cancels image navigation after leaving Flow or switching projects and back', async () => {
  for (const next of [{ projectId: 'demo', inFlow: false }, { projectId: 'otro', inFlow: true }]) {
    const scope = { projectId: 'demo', inFlow: true }
    const flowRouteRef = { current: scope }
    const load = deferred()
    const destinations = []
    let guard
    const { openAgentFlowStage } = await appActions(['openAgentFlowStage'], {
      flowRouteRef, assertFlowTarget: agentFlow.assertFlowTarget,
      imageId: 'current', imageUrl: 'current.png', sessionId: 'session',
      async loadSavedImage(id, _origin, _editor, { isCurrent, onFlowLoaded }) {
        assert.equal(id, 'im')
        guard = isCurrent
        const loaded = await load.promise
        if (isCurrent()) onFlowLoaded()
        return loaded
      },
      setProjectImageView() {}, setFlowMask() {},
      navigateToWorkspace: (...args) => destinations.push(args),
    })
    const item = { id: 'image', group: 'project', tab: 'projectImages' }
    const opening = openAgentFlowStage(item, imageSnapshot)
    assert.equal(guard(), true)
    flowRouteRef.current = next
    assert.equal(guard(), false)
    flowRouteRef.current = { ...scope }
    load.resolve('im')
    await opening
    assert.deepEqual(destinations, [])
    await openAgentFlowStage(item, imageSnapshot)
    assert.deepEqual(destinations, [['project', 'projectImages']])
  }
})

test('Corte 10.1 locks image selection and import while opening', async () => {
  const load = await loadInteractiveAgentFlow()
  const render = mountInteractiveAgentFlow(hooks => load(hooks), {
    project: { project_id: 'demo' },
    images: [{ image_id: 'im', project_ids: ['demo'] }],
    activeImageId: 'im', onOpenStage() {},
  })
  try {
    let tree = render()
    const field = findFlowElement(tree, element => element.type === 'input' && element.props.type === 'file')
    field.props.onChange({ currentTarget: { files: [{ name: 'demo.png' }] } })
    tree = render()
    const progress = findFlowElement(tree, element => element.props.onOpenStage)
    assert.equal(typeof progress.props.setOpening, 'function', 'stage opening must lock the parent controls')
    progress.props.setOpening(true)
    tree = render()
    for (const type of ['select', 'input', 'button']) {
      const control = findFlowElement(tree, element => element.type === type &&
        (type === 'select' || element.props.type === (type === 'input' ? 'file' : 'submit')))
      assert.equal(control.props.disabled, true)
    }
  } finally {
    render.unmount()
  }
})

test('Corte 10.1 drops a retained library reply before changing image or traces', async () => {
  const reply = deferred()
  const requested = deferred()
  const applied = []
  let current = true
  const { loadSavedImage } = await appActions(['loadSavedImage'], {
    ensureSessionReady: async () => 'original',
    flushDraftIfNeeded: async () => applied.push('flush'),
    scribbleAutosaveDirtyRef: { current: false },
    savedImages: [{ image_id: 'im', scribble_origin: 'modelo' }],
    withLoad: (_key, task) => task(),
    async apiPost(path, payload) {
      if (path === '/api/session/new') return { payload: { session_id: 'opening' } }
      requested.resolve(payload)
      return reply.promise
    },
    applyImageB64: () => applied.push('image'),
    b64ToDataUrl: () => applied.push('decode'),
    setSessionId: () => applied.push('session'),
    setImageId: () => applied.push('id'),
    setScribbleOrigin: () => applied.push('origin'),
    toast: (...args) => applied.push(args),
    errMsg: error => error.message,
  })
  const opening = loadSavedImage('im', undefined, false, { isCurrent: () => current, flowSession: { id: 'original' } })
  const payload = await requested.promise
  current = false
  reply.resolve({ payload: { image_id: 'im', image_b64: 'photo' } })
  await opening
  assert.equal(payload.scribble_origin, 'modelo')
  assert.equal(payload.session_id, 'opening')
  assert.deepEqual(applied, [])
})

test('Corte 10.2 validates every run ID and passes only saved four-point contacts', async () => {
  const points = [[1, 2], [3, 4], [5, 6], [7, 8]]
  const scope = { projectId: 'demo', inFlow: true }
  const calls = []
  const savedRun = { run_id: 'run/1', project_id: 'demo', image_id: 'im',
    edge_review: { circles: { good: { points }, short: { points: points.slice(1) }, empty: null, string: { points: 'abcd' } } } }
  let returned = savedRun
  const { openAgentFlowStage } = await appActions(['openAgentFlowStage'], {
    flowRouteRef: { current: scope }, assertFlowTarget: agentFlow.assertFlowTarget,
    imageId: 'im', imageUrl: 'photo', sessionId: 'session',
    apiGet(path) { assert.equal(path, '/api/agent/runs/run%2F1'); return returned },
    openAgentDiameter: (...args) => calls.push(args),
    setFlowMask() {}, navigateToWorkspace() {},
  })
  const item = { id: 'diameters' }
  const snapshot = { ...imageSnapshot, saved: { run_id: 'run/1' } }
  for (const mismatch of [{ run_id: 'other' }, { project_id: 'foreign' }, { image_id: 'foreign' }]) {
    returned = { ...savedRun, ...mismatch }
    await assert.rejects(openAgentFlowStage(item, snapshot), /ejecución/)
  }
  assert.deepEqual(calls, [])
  returned = savedRun
  await openAgentFlowStage(item, snapshot)
  assert.equal(calls[0][0], savedRun)
  assert.deepEqual(calls[0][1], { good: points })
  assert.equal(calls[0][3].isCurrent(), true)
  returned = { ...savedRun, edge_review: {} }
  await openAgentFlowStage({ id: 'calibration' }, snapshot)
  assert.deepEqual(calls[1][1], {})
})

test('Corte 10.2 opens the standard scale editor without a run', async () => {
  const actions = []
  const { openAgentFlowStage } = await appActions(['openAgentFlowStage'], {
    flowRouteRef: { current: { projectId: 'demo', inFlow: true } },
    assertFlowTarget: agentFlow.assertFlowTarget, imageId: 'current', imageUrl: 'photo', sessionId: 'session',
    loadSavedImage: async (id, _origin, _editor, { onFlowLoaded }) => { actions.push(['load', id]); onFlowLoaded(); return id },
    setSavedCircleBatch: batch => actions.push(batch), setFlowMask() {},
    navigateToWorkspace: (...args) => actions.push(args),
  })
  await openAgentFlowStage({ id: 'diameters' }, imageSnapshot)
  assert.deepEqual(actions, [])
  await openAgentFlowStage({ id: 'calibration' }, imageSnapshot)
  assert.deepEqual(actions, [['load', 'im'], { imageId: 'im', standardEditor: true }, ['agent', 'agentDiameter']])
})

test('Corte 10.2 drops a stale editor reply and never detects contacts for an explicit empty map', async () => {
  const response = deferred()
  const started = deferred()
  const applied = []
  let current = true
  const { openAgentDiameter } = await appActions(['openAgentDiameter'], {
    imageId: 'im', imageUrl: 'photo', activeProjectId: 'demo',
    ensureSessionReady: async () => 'session',
    apiGet(path) { started.resolve(path); return response.promise },
    apiPost() { assert.fail('Flow cannot save editor geometry') },
    detectCircleContacts() { assert.fail('Flow cannot detect contacts') },
    clearDiameterLocalState: () => applied.push('clear'),
    syncDiameterPointPayload: () => applied.push('sync'),
    setSavedCircleBatch: () => applied.push('batch'),
    setUseAgentMask: () => applied.push('mask'),
    selectDiameterDrawingTool: () => applied.push('tool'),
    navigateToWorkspace: () => applied.push('navigate'),
  })
  const opening = openAgentDiameter({ run_id: 'run', image_id: 'im' }, {}, null, {
    isCurrent: () => current, flowSession: { id: 'session' },
  })
  assert.equal(await started.promise, '/api/diameter-research/points/load?session_id=session&image_id=im&agent_run=run')
  current = false
  response.resolve({ points: [] })
  await opening
  assert.deepEqual(applied, [])
})

test('Corte 10.3 refreshes and opens Analysis for the linked project and unscaled image', async () => {
  const actions = {}
  const calls = []
  const bindings = {
    flowRouteRef: { current: { projectId: 'demo', inFlow: true } },
    assertFlowTarget: agentFlow.assertFlowTarget, sessionId: 'session',
    imageId: 'another', imageUrl: 'photo',
    refreshDiameterMeasurementSummary: async () => { calls.push('summary'); return true },
    loadSavedImage: async id => { calls.push(`load ${id}`); return id },
    setFlowMask() {},
    navigateToWorkspace: (...args) => calls.push(args),
  }
  for (const key of ['ReviewProjectId', 'DiamAnalysisImageView', 'DiamAnalysisSelectedImages',
    'DiamAnalysisSelectedTags', 'DiamAnalysisIncludeUncalibrated', 'DiamAnalysisUnit',
    'DiamAnalysisResult', 'FlowAnalysisProjectId']) {
    bindings['set' + key] = value => { actions[key] = value }
  }
  const { openAgentFlowStage } = await appActions(['openAgentFlowStage'], bindings)
  const item = { id: 'analysis', group: 'analysis', tab: 'diameterAnalysisSelect' }
  await openAgentFlowStage(item, imageSnapshot)
  assert.deepEqual(calls, [])
  await openAgentFlowStage(item, { ...imageSnapshot, saved: { counts: { registrados: 2 } } })
  assert.deepEqual(calls, ['summary', ['analysis', 'diameterAnalysisSelect']])
  assert.deepEqual(actions, {
    ReviewProjectId: 'demo', DiamAnalysisImageView: 'active',
    DiamAnalysisSelectedImages: { im: true }, DiamAnalysisSelectedTags: [],
    DiamAnalysisIncludeUncalibrated: true, DiamAnalysisUnit: 'px', DiamAnalysisResult: null,
    FlowAnalysisProjectId: 'demo',
  })
})

test('Corte 10.3 drops an analysis summary after the route becomes stale', async () => {
  const reply = deferred()
  const applied = []
  let current = true
  const { refreshDiameterMeasurementSummary } = await appActions(['refreshDiameterMeasurementSummary'], {
    diamSummaryRequest: { current: 0 },
    withLoad: (_key, task) => task(),
    apiGet: () => reply.promise,
    setDiamMeasurementSummaryByImage: () => applied.push('summary'),
    setDiamImageScales: () => applied.push('scales'),
  })
  const pending = refreshDiameterMeasurementSummary({ isCurrent: () => current })
  current = false
  reply.resolve({ items: [{ image_id: 'im', measurement_count: 2 }] })
  await pending
  assert.deepEqual(applied, [])
})

test('Corte 10.3 keeps the linked image and project on both Analysis tabs despite project tag defaults', async () => {
  const tags = [{ category: 'fiber_type', label: 'Default' }]
  for (const workspaceTab of ['diameterAnalysisSelect', 'diameterAnalysisHistogram', 'projectImages']) {
    const { requiredDiameterAnalysisTags } = await appActions(['requiredDiameterAnalysisTags'], {
      flowAnalysisProjectId: 'demo', analysisProjectId: 'demo',
      diamAnalysisSelectedTags: [], diamAnalysisImageView: 'active', reviewProjectTags: tags, workspaceTab,
    })
    const requiredTags = requiredDiameterAnalysisTags()
    assert.deepEqual(requiredTags, workspaceTab === 'projectImages' ? tags : [])
    if (workspaceTab === 'projectImages') continue
    const { diameterAnalysisFilters } = await appActions(['diameterAnalysisFilters'], {
      diamAnalysisImageView: 'active', analysisProjectId: 'demo',
      selectedDiamAnalysisImageIds: ['im'], diamAnalysisRequiredTags: requiredTags,
    })
    assert.deepEqual(diameterAnalysisFilters(), { image_ids: ['im'], project_ids: ['demo'], structured_tags: [] })
  }
})

test('Corte 10.1 opens a freshly imported image before the library list catches up', async () => {
  const meta = { image_id: 'im', image_name: 'fresh.png', project_ids: ['demo'] }
  const calls = []
  let library = { items: [{ image_id: 'different', project_ids: ['demo'] }], requestId: 2 }
  const flowSession = { id: 'previous', projectId: 'demo' }
  const actions = {
    isCurrent: () => true, flowSession,
  }
  const { loadSavedImage } = await appActions(['loadSavedImage'], {
    scribbleAutosaveDirtyRef: { current: false }, savedImages: library.items,
    withLoad: (_key, task) => task(),
    apiPost: async path => path === '/api/session/new' ? { payload: { session_id: 'next' } } : {
      payload: { image_id: 'im', image_b64: 'photo', library_meta: meta, scribble_draft: {
        found: true, scribble_map_b64: 'draft', meta: { scribble_origin: 'modelo' },
      } },
    },
    b64ToDataUrl: data => data, decodeImage: async url => url,
    applyDecodedImage: image => { calls.push(['image', image]); return true },
    restoreDecodedScribble: image => calls.push(['draft', image]),
    setSessionId: id => calls.push(['session', id]),
    updateDiamCalibration() {}, DEFAULT_DIAM_CALIBRATION: {},
    setImageId: id => calls.push(['id', id]), setSelectedSavedImageId() {}, setImageName() {},
    setLibrarySnapshot: update => { library = update(library) },
    resetImageScopedState() {}, setDraftInfo() {},
    setScribbleOrigin: origin => calls.push(['origin', origin]),
    refreshResults: async () => {}, loadDiameterPoints: async () => {},
    loadLocoDatasetCirclesFromBackend: async () => {}, refreshDiameterRuns: async () => {},
    loadCalibrationForImage: async () => {}, refreshValidationCases: async () => {},
    maskRunListByImage: {}, maskIndexByImage: {}, toast() {},
  })
  assert.equal(await loadSavedImage('im', undefined, false, actions), 'im')
  assert.equal(flowSession.id, 'next')
  assert.deepEqual(calls, [['image', 'photo'], ['draft', 'draft'], ['session', 'next'], ['id', 'im'], ['origin', 'modelo']])
  assert.deepEqual(library, { items: [{ image_id: 'different', project_ids: ['demo'] }, meta], requestId: 2 })
})

test('Flujo shows a missing linked mask with no selection even when another mask exists', async () => {
  const load = await loadInteractiveAgentFlow('AgentMaskPanel')
  const masks = ['latest', 'linked'].map(mask_id => ({
    mask_id, source: mask_id, created_at: '2026-01-01', counts: {},
  }))
  for (const [initialMaskId, selected] of [['missing', ''], ['linked', 'linked'], ['', 'latest']]) {
    const reply = deferred()
    const render = mountInteractiveAgentFlow(hooks => load(hooks, 'default', {
      API_BASE: '', apiGet: () => reply.promise,
    }), {
      project: { project_id: 'demo' }, imageId: 'im', initialMaskId,
      images: [{ image_id: 'im', project_ids: ['demo'] }],
    })
    try {
      render()
      reply.resolve(masks)
      await new Promise(setImmediate)
      const tree = render()
      const select = findFlowElement(tree, element => element.type === 'select' &&
        React.Children.toArray(element.props.children).some(option => option.props.value === 'latest'))
      assert.equal(select.props.value, selected)
      const alert = findFlowElement(tree, element => element.props.role === 'alert')
      if (initialMaskId === 'missing') {
        assert.match(alert.props.children, /máscara enlazada missing/)
        assert.equal(findFlowElement(tree, element => element.type === 'img'), undefined)
      } else {
        assert.equal(alert, undefined)
      }
    } finally {
      render.unmount()
    }
  }
})

async function startFlowHydration({ openRun = false } = {}) {
  const route = { projectId: 'demo', inFlow: true }
  const flowRouteRef = { current: route }
  const circleRead = deferred()
  const circleReply = deferred()
  const editorRead = deferred()
  const editorReply = deferred()
  const scribbleAutosaveDirtyRef = { current: false }
  const origin = { Canvas: 'origen', Scribble: 'trazos originales', SessionId: 'original', ImageId: 'origen' }
  const state = { ...origin }
  const calibrationAutosaveRef = { current: {} }
  const bindings = {
    flowRouteRef, scribbleAutosaveDirtyRef, calibrationAutosaveRef,
    activeProjectId: 'demo',
    assertFlowTarget: agentFlow.assertFlowTarget,
    imageId: 'origen', imageUrl: 'origen.png', sessionId: 'original',
    savedImages: [], maskRunListByImage: {}, maskIndexByImage: {}, editorRun: '',
    DEFAULT_DIAM_CALIBRATION: {},
    withLoad: (_key, task) => task(),
    detectCircleContacts() { assert.fail('Flow cannot detect contacts') },
    async apiPost(path, payload) {
      if (path === '/api/session/new') return { payload: { session_id: 'staged' } }
      assert.equal(path, '/api/library/load')
      assert.equal(payload.session_id, 'staged')
      return { payload: {
        image_id: 'im', image_b64: 'photo', library_meta: { image_id: 'im', project_ids: ['demo'] },
        scribble_draft: { found: true, scribble_map_b64: 'draft', meta: { scribble_origin: 'modelo' } },
      } }
    },
    async apiGet(url) {
      const { pathname, searchParams } = new URL(url, 'http://test')
      if (pathname === '/api/agent/runs/run') return {
        run_id: 'run', image_id: 'im', project_id: 'demo', width: 96, height: 64,
        circles: [{ id: 'saved', x: 4, y: 5, radius_px: 2 }],
      }
      assert.equal(searchParams.get('image_id'), 'im')
      switch (pathname) {
        case '/api/results/list': return { payload: { items: [{ run_id: 'mask' }] } }
        case '/api/review/list': return { payload: { items: [{ decision: 'accepted' }] } }
        case '/api/diameter-research/points/load':
          assert.equal(searchParams.get('session_id'), 'staged')
          if (searchParams.get('agent_run') === 'run') {
            editorRead.resolve()
            return editorReply.promise
          }
          return { points: [{ x: 1, y: 2 }] }
        case '/api/diameter-research/loco-dataset/circles/load':
          circleRead.resolve()
          return circleReply.promise
        case '/api/diameter-research/results/list': return { items: [{ run_id: 'diameter' }] }
        case '/api/diameter-research/calibration/load': return { calibration: { known_value: 10, unit_per_px: 2 } }
        case '/api/diameter-research/validation/cases': return { items: [{ case_id: 'validation' }] }
        default: assert.fail(`Unexpected request: ${url}`)
      }
    },
    b64ToDataUrl: data => data,
    decodeImage: async data => data,
    applyDecodedImage: data => { state.Canvas = data; return true },
    restoreDecodedScribble: data => { state.Scribble = data; return true },
    resetImageScopedState: () => { state.Reset = true },
    clearDiameterLocalState() {},
    selectDiameterDrawingTool() {},
    syncDiameterPointPayload: payload => {
      state.Points = payload.points
      if (payload.geometry) state.Geometry = payload.geometry
    },
    locoDatasetCirclesRef: { current: [] },
    setLocoDatasetCachedCounts() {},
    updateDiamCalibration: value => { state.Calibration = value },
    calibrationSaveSignature: (_value, id = 'origen') => id,
    navigateToWorkspace: (...args) => { state.Destination = args },
    toast: level => { if (level !== 'success') assert.fail(`Unexpected notice: ${level}`) },
    errMsg: error => error.message,
    setLibrarySnapshot: update => { state.Library = update({ items: [] }) },
  }
  for (const key of [
    'SessionId', 'ImageId', 'SelectedSavedImageId', 'ImageName', 'DraftInfo', 'ScribbleOrigin',
    'ProjectImageView', 'FlowMask', 'Runs', 'ActiveRunId', 'Reviews', 'LocoDatasetCircles',
    'LocoDatasetSelectedId', 'LocoDatasetDraftCircle', 'LocoDatasetFeatures', 'LocoDatasetSaveInfo',
    'DiamRuns', 'DiamActiveRunId', 'ValidationCases', 'ValidationActiveCaseId', 'SavedCircleBatch', 'UseAgentMask',
  ]) {
    bindings[`set${key}`] = value => { state[key] = typeof value === 'function' ? value(state[key]) : value }
  }
  const { openAgentFlowStage } = await appActions([
    'openAgentFlowStage', 'openAgentDiameter', 'loadSavedImage', 'refreshResults', 'loadDiameterPoints',
    'loadLocoDatasetCirclesFromBackend', 'refreshDiameterRuns', 'loadCalibrationForImage', 'refreshValidationCases',
  ], bindings)
  const opening = openRun
    ? openAgentFlowStage({ id: 'diameters' }, { ...imageSnapshot, saved: { run_id: 'run' } })
    : openAgentFlowStage({ id: 'image', group: 'project', tab: 'projectImages' }, imageSnapshot)
  await Promise.race([circleRead.promise, opening.then(() => assert.fail('Opening ended before reading circles'))])
  const finish = () => circleReply.resolve({ payload: { circles: [{ candidate_id: 'circle', radius_px: 3 }] } })
  return {
    opening, finish, state, origin, flowRouteRef, scribbleAutosaveDirtyRef, calibrationAutosaveRef,
    editorRead, editorReply,
  }
}

test('Flujo preserves the origin and a subsequent destination when invalidated during hydration', async () => {
  const { opening, finish, state, origin, flowRouteRef } = await startFlowHydration()
  const beforeLeaving = { ...state }
  flowRouteRef.current = { projectId: 'otro', inFlow: false }
  const destination = { Canvas: 'posterior', Scribble: 'otros trazos', SessionId: 'posterior', ImageId: 'posterior',
    Destination: ['project', 'later'] }
  Object.assign(state, destination)
  const beforeReply = { ...state }
  finish()
  await opening
  assert.deepEqual(beforeLeaving, origin, 'Flujo must leave the origin intact while saved circles are pending')
  assert.deepEqual(state, beforeReply, 'A late reply must leave the subsequent destination intact')
})

test('Flujo applies the complete saved image and opens its destination after hydration', async () => {
  const { opening, finish, state, origin, calibrationAutosaveRef } = await startFlowHydration()
  const beforeReply = { ...state }
  finish()
  await opening
  assert.deepEqual(beforeReply, origin)
  assert.equal(state.Canvas, 'photo')
  assert.equal(state.Scribble, 'draft')
  assert.equal(state.ScribbleOrigin, 'modelo')
  assert.equal(state.SessionId, 'staged')
  assert.equal(state.ImageId, 'im')
  assert.equal(state.Runs[0].run_id, 'mask')
  assert.equal(state.Reviews[0].decision, 'accepted')
  assert.deepEqual(state.Points, [{ x: 1, y: 2 }])
  assert.equal(state.LocoDatasetCircles[0].candidate_id, 'circle')
  assert.equal(state.DiamRuns[0].run_id, 'diameter')
  assert.equal(state.Calibration.unit_per_px, 2)
  assert.equal(calibrationAutosaveRef.current.signature, 'im')
  assert.equal(state.ValidationCases[0].case_id, 'validation')
  assert.deepEqual(state.Destination, ['project', 'projectImages'])
})

test('Flujo preserves new unsaved traces created while hydration is pending', async () => {
  const { opening, finish, state, origin, scribbleAutosaveDirtyRef } = await startFlowHydration()
  scribbleAutosaveDirtyRef.current = true
  state.Scribble = 'trazos nuevos'
  finish()
  await assert.rejects(opening, /trazos pendientes/)
  assert.deepEqual(state, { ...origin, Scribble: 'trazos nuevos' })
})

test('Flujo keeps the active image until the linked run is ready and opens a first visit without saving', async () => {
  const { opening, finish, state, origin, editorRead, editorReply } = await startFlowHydration({ openRun: true })
  finish()
  await Promise.race([editorRead.promise, opening.then(() => assert.fail('Opening ended before reading the linked editor'))])
  const beforeEditor = { ...state }
  editorReply.resolve({ found: false, points: [], geometry: { circles: [] } })
  await opening
  assert.deepEqual(beforeEditor, origin)
  assert.equal(state.SessionId, 'staged')
  assert.equal(state.ImageId, 'im')
  assert.equal(state.Scribble, 'draft')
  assert.deepEqual(state.Points, [{ x: 4, y: 5 }])
  assert.equal(state.Geometry.circles[0].geometry_id, 'agent_run_saved')
  assert.equal(state.SavedCircleBatch.agentRun, 'run')
  assert.deepEqual(state.Destination, ['agent', 'agentDiameter'])
})

test('Flujo reopens a cleared linked editor without restoring run circles', async () => {
  const { opening, finish, state, editorRead, editorReply } = await startFlowHydration({ openRun: true })
  finish()
  await Promise.race([editorRead.promise, opening.then(() => assert.fail('Opening ended before reading the linked editor'))])
  editorReply.resolve({ found: true, points: [], geometry: { circles: [] } })
  await opening
  assert.deepEqual(state.Points, [])
  assert.deepEqual(state.Geometry.circles, [])
  assert.equal(state.SavedCircleBatch.agentRun, 'run')
  assert.equal(state.UseAgentMask, true)
  assert.deepEqual(state.Destination, ['agent', 'agentDiameter'])
})
