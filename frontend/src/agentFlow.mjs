const STEPS = [
  ['image', 'Imagen', 'LOCO guarda una copia de trabajo. El agente puede abrir la vista general y pedir recortes.', 'project', 'projectImages'],
  ['calibration', 'Escala', 'La barra convierte píxeles a una unidad física.', 'agent', 'agentDiameter'],
  ['scribbles', 'Trazos', 'Los ejemplos de fibra, halo y fondo guían la segmentación.', 'agent', 'agentMask'],
  ['mask', 'Máscara', 'La segmentación separa las fibras del fondo.', 'agent', 'agentMask'],
  ['circles', 'Círculos', 'Se guardan posiciones candidatas para medir las fibras.', 'agent', 'agentMode'],
  ['edges', 'Cruces', 'Se buscan cuatro contactos con los dos bordes de cada fibra.', 'agent', 'agentMode'],
  ['diameters', 'Diámetros', 'LOCO calcula el ancho transversal de cada fibra.', 'agent', 'agentDiameter'],
  ['analysis', 'Análisis', 'Las mediciones registradas alimentan la distribución y el histograma.', 'analysis', 'diameterAnalysisSelect'],
]

export const inputLabels = {
  overview: 'vista general',
  crop: 'recorte',
  scale: 'escala',
  skill: 'guía de etapa',
  targets: 'objetivos',
  mask: 'máscara',
  circles: 'círculos',
  contacts: 'cruces',
  measurements: 'mediciones',
}

export function agentSetup(status, provider) {
  if (!status?.desktop || !['hermes', 'codex', 'other'].includes(provider)) return ''
  const windows = status.platform === 'win32'
  if (!windows && status.platform !== 'darwin') return ''
  const prefix = windows ? "$app = Join-Path $env:LOCALAPPDATA 'Programs\\LOCO Detector'\n" : ''
  const command = windows ? '"$app\\runtime\\python.exe"' : '"$HOME/Applications/LOCO.app/Contents/MacOS/LOCO"'
  const args = windows ? '"$app\\launch.py" mcp' : 'mcp'
  if (provider === 'hermes') return `${prefix}hermes mcp add loco --command ${command} --args ${args}`
  if (provider === 'codex') return `${prefix}codex mcp add loco -- ${command} ${args}`
  return `${prefix}Transporte: stdio\nComando: ${command}\nArgumentos: ${args}`
}

export function startFlowPolling({ read, accept, fail, schedule = setTimeout, cancel = clearTimeout }) {
  let stopped = false
  let timer

  async function tick() {
    if (stopped) return
    timer = undefined
    try {
      const value = await read()
      if (!stopped) accept(value)
    } catch (error) {
      if (!stopped) fail(error)
    } finally {
      if (!stopped) timer = schedule(tick, 3000)
    }
  }

  void tick()
  return () => {
    stopped = true
    if (timer !== undefined) cancel(timer)
  }
}

export function assertFlowTarget(snapshot, projectId) {
  if (!projectId || !snapshot?.image_id?.trim() || snapshot.project_id !== projectId) {
    throw new Error('El resultado pertenece a otro proyecto o imagen.')
  }
  return snapshot.image_id
}

export function selectFlowMask(items, initialMaskId) {
  if (!initialMaskId) return items[0]?.mask_id || ''
  if (items.some(item => item.mask_id === initialMaskId)) return initialMaskId
  throw new Error(`La máscara enlazada ${initialMaskId} no está disponible.`)
}

export function stagesFor(snapshot) {
  const { image, saved = {}, activity } = snapshot ?? {}
  const { scale, scribbles = {}, mask_id, mask_source, run_id, circles = 0, counts = {} } = saved
  const { n_fg = 0, n_halo = 0, n_bg = 0 } = scribbles
  const { marcar_bordes = 0, revisar = 0, registrar = 0, registrados = 0 } = counts
  const edges = circles - marcar_bordes
  const validDiameters = registrar + registrados
  const detectorMask = mask_source === 'agente'
  const countStatus = count => {
    if (count === 0) return 'Pendiente'
    return count === circles ? 'Guardado' : 'Parcial'
  }

  const evidence = {
    image: [
      image ? 'Guardado' : 'Pendiente',
      image ? `${image.name} · ${image.width ?? '—'} × ${image.height ?? '—'} px` : '',
    ],
    calibration: [
      scale ? 'Guardado' : snapshot ? 'Sin escala' : 'Pendiente',
      scale ? `${scale.valor_por_px} ${scale.unidad}/px` : 'Sin escala, los valores quedan en px.',
    ],
    scribbles: [
      n_fg + n_halo + n_bg ? 'Guardado' : 'Pendiente',
      `Fibra ${n_fg} · Halo ${n_halo} · Fondo ${n_bg} px`,
    ],
    mask: [
      mask_id || detectorMask ? 'Guardado' : 'Pendiente',
      [mask_source && `Fuente: ${mask_source}`, mask_id && `ID: ${mask_id}`].filter(Boolean).join(' · '),
    ],
    circles: [
      circles ? 'Guardado' : run_id ? 'Para revisar' : 'Pendiente',
      `${circles} vigentes${run_id ? ` · Ejecución ${run_id}` : ''}`,
    ],
    edges: [countStatus(edges), `${edges}/${circles} con cruces · ${marcar_bordes} pendientes`],
    diameters: [
      revisar ? 'Para revisar' : countStatus(validDiameters),
      `${validDiameters}/${circles} válidos · ${revisar} para revisar`,
    ],
    analysis: [countStatus(registrados), `${registrados}/${circles} registrados`],
  }

  let reportedStatus = ''
  if (activity?.state === 'running') reportedStatus = 'En curso (reportado)'
  if (activity?.state === 'failed') reportedStatus = 'Interrumpido (reportado)'

  return STEPS.map(([id, title, description, group, tab]) => {
    const [status, detail] = evidence[id]
    return {
      id,
      title,
      description,
      group,
      tab: id === 'mask' && detectorMask ? 'agentMode' : tab,
      status,
      detail: snapshot ? detail : '',
      active: activity?.stage === id ? reportedStatus : '',
      inputs: activity?.inputs_by_stage?.[id] ?? [],
    }
  })
}

export function createLibraryRefreshTracker() {
  let lastStarted = 0
  let minimumRequestId = 1

  return {
    start() {
      return ++lastStarted
    },
    afterImport() {
      minimumRequestId = lastStarted + 1
      return minimumRequestId
    },
    accept(requestId) {
      if (requestId < minimumRequestId) return false
      minimumRequestId = requestId + 1
      return true
    },
  }
}

export async function importForFlow(postForm, sessionId, projectId, file) {
  if (typeof sessionId !== 'string' || !sessionId || typeof projectId !== 'string' || !projectId || !file) {
    throw new Error('Selecciona un proyecto y una imagen.')
  }

  const form = new FormData()
  form.append('session_id', sessionId)
  form.append('project_id', projectId)
  form.append('file', file)
  const response = await postForm('/api/agent/images/import', form)
  const payload = response?.payload
  if (payload?.project_id !== projectId || typeof payload.image_id !== 'string' || !payload.image_id) {
    throw new Error('LOCO no confirmó el destino de la imagen.')
  }
  return payload.image_id
}

const imageNameOrder = new Intl.Collator('es', { numeric: true, sensitivity: 'base' })

const foldSearchText = text => text.trim().toLocaleLowerCase('es')
  .normalize('NFD').replace(/\p{M}/gu, '')

export function visibleImages(images, query, order) {
  const words = foldSearchText(query).match(/\S+/g)
  if (!words && order === 'original') return images
  const matches = images.filter(({ image_id, image_name }) => {
    if (!words) return true
    const name = foldSearchText(image_name || '')
    const id = foldSearchText(image_id)
    return words.every(word => name.includes(word) || id.includes(word))
  })

  if (order === 'asc' || order === 'desc') {
    const direction = order === 'asc' ? 1 : -1
    matches.sort((a, b) => direction * imageNameOrder.compare(
      a.image_name || a.image_id,
      b.image_name || b.image_id
    ))
  }

  return matches
}

export function flowPrompt(projectId, imageId) {
  return `En LOCO, procesa la imagen guardada con ID ${JSON.stringify(imageId)} del proyecto ${JSON.stringify(projectId)}. No la reimportes. Lee la guía de LOCO y reporta el avance de cada etapa en Flujo del agente; guarda y verifica en Análisis.`
}
