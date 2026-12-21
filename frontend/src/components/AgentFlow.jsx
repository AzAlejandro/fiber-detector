import React, { useEffect, useRef, useState } from 'react'
import { API_BASE, apiGet, apiPost } from '../api'
import { agentSetup, flowPrompt, inputLabels, stagesFor, startFlowPolling, visibleImages } from '../agentFlow.mjs'

const EMPTY_IMAGES = []

function CopyField({ text, label }) {
  const field = useRef(null)
  const [message, setMessage] = useState('')

  async function copy() {
    try {
      await navigator.clipboard.writeText(text)
      setMessage('Copiado.')
    } catch {
      field.current?.focus()
      field.current?.select()
      setMessage('Cópialo manualmente.')
    }
  }

  return <div>
    <textarea aria-label={label} ref={field} readOnly value={text} rows={4} />
    <button type="button" onClick={copy}>{label}</button>
    <small role="status">{message}</small>
  </div>
}

const CHECK_PATH = '/api/agent/flow/check'

function explicitApiBase(value) {
  const address = value.trim()
  // URL also accepts forms like https:///host and normalizes empty userinfo.
  if (!/^https?:\/\/[^/@?#\\\s]+(?:\/[^?#\\\s]*)?$/i.test(address) || /[\x00-\x1f\x7f]/.test(address)) return ''
  try {
    const url = new URL(address)
    if (url.hostname && !url.username && !url.password) return address.replace(/\/+$/, '')
  } catch {
    return ''
  }
  return ''
}

export function AgentConnectionGuide() {
  const [provider, setProvider] = useState('hermes')
  const [method, setMethod] = useState('mcp')
  const [apiUrl, setApiUrl] = useState('')
  const [status, setStatus] = useState(null)
  const [busy, setBusy] = useState(false)
  const [code, setCode] = useState('')
  const [verified, setVerified] = useState(false)
  const [error, setError] = useState('')
  const [retry, setRetry] = useState(0)
  const action = useRef(null)
  const stopReading = useRef(null)
  const desktopRecipe = agentSetup(status, provider)
  const useExplicitApi = Boolean(desktopRecipe) && method === 'api'
  const recipe = useExplicitApi ? '' : desktopRecipe
  const apiAddress = useExplicitApi ? explicitApiBase(apiUrl) : ''
  const canCreateChallenge = status?.ready && (!useExplicitApi || Boolean(apiAddress))
  const base = API_BASE || (typeof window !== 'undefined' ? window.location.origin : '')

  useEffect(() => () => action.current?.abort(), [])

  function resetChallenge() {
    stopReading.current?.()
    setCode('')
    setVerified(false)
  }

  function changeContext() {
    action.current?.abort()
    action.current = null
    resetChallenge()
    setBusy(false)
    setError('')
  }

  function changeProvider(event) {
    changeContext()
    setProvider(event.target.value)
  }

  function changeMethod(event) {
    changeContext()
    setMethod(event.target.value)
  }

  function changeApiUrl(event) {
    changeContext()
    setApiUrl(event.target.value)
  }

  async function runAction(request, accept, fail) {
    if (action.current) return
    const controller = new AbortController()
    action.current = controller
    setBusy(true)
    setError('')
    try {
      const result = await request(controller.signal)
      if (!controller.signal.aborted) accept(result)
    } catch {
      if (!controller.signal.aborted) fail()
    } finally {
      if (action.current === controller) {
        action.current = null
        if (!controller.signal.aborted) setBusy(false)
      }
    }
  }

  function checkEngine() {
    return runAction(
      signal => apiGet('/api/agent/connection', { signal, cache: 'no-store' }),
      data => {
        setStatus(data)
        if (!data.ready) resetChallenge()
      },
      () => {
        resetChallenge()
        setStatus(null)
        setError('No se pudo comprobar el motor.')
      },
    )
  }

  function createChallenge() {
    if (!canCreateChallenge || action.current) return
    resetChallenge()
    return runAction(
      () => apiPost(CHECK_PATH, {}),
      data => setCode(data.code),
      () => setError('No se pudo generar el código. Comprueba el motor y reintenta.'),
    )
  }

  useEffect(() => {
    if (!code) return
    const controller = new AbortController()
    const stop = startFlowPolling({
      read: () => apiGet(CHECK_PATH + '/' + code, { signal: controller.signal, cache: 'no-store' }),
      accept(result) {
        setError('')
        if (result.verified) {
          cancelReading()
          setCode('')
          setVerified(true)
        }
      },
      fail(err) {
        if (err.status === 404) {
          cancelReading()
          setCode('')
          setError('La prueba venció. Genera otra.')
        } else {
          setError('No se pudo leer la respuesta. Vuelve a intentarlo.')
        }
      },
    })

    function cancelReading() {
      stop()
      controller.abort()
    }
    stopReading.current = cancelReading
    return () => {
      cancelReading()
      stopReading.current = null
    }
  }, [code, retry])

  function refreshChallenge() {
    stopReading.current?.()
    setRetry(n => n + 1)
  }

  const toolPrefix = provider === 'hermes' ? 'mcp_loco_' : ''
  let prompt
  if (recipe) {
    prompt = `En LOCO, llama a ${toolPrefix}conexion_loco con codigo="${code}" y luego consulta ${toolPrefix}guia_loco. No cargues una imagen.`
  } else if (useExplicitApi) {
    prompt = [
      'Desde este cliente, comprueba la conexión.',
      `GET ${apiAddress}/api/agent/connection`,
      'Si el GET no devuelve ready=true, detente sin hacer el POST ni el GET de la guía.',
      'Solo si ready=true en esa respuesta, confirma sin credenciales.',
      `POST ${apiAddress}${CHECK_PATH}/${code}`,
      'Después de confirmar, consulta la guía.',
      `GET ${apiAddress}/api/agent/guide`,
      'No cargues una imagen.',
    ].join('\n')
  } else {
    prompt = `Comprueba GET ${base}/api/agent/connection. Si ready es true, confirma con POST ${base}${CHECK_PATH}/${code} y luego lee GET ${base}/api/agent/guide. Desde otro equipo o contenedor, usa una dirección de esta instancia accesible desde tu entorno. No cargues una imagen.`
  }

  return <section className="card">
    <h3>1. Conecta un agente</h3>
    <label className="field">Cliente local
      <select value={provider} onChange={changeProvider}>
        <option value="hermes">Hermes</option>
        <option value="codex">Codex</option>
        <option value="other">Otro cliente local</option>
      </select>
    </label>
    <button type="button" disabled={busy} onClick={checkEngine}>Comprobar motor</button>
    {status && <p>{status.ready
      ? `Motor disponible · versión ${status.version} · proyecto ${status.active_project_id || 'sin seleccionar'}`
      : 'Motor disponible · faltan las guías de LOCO'}</p>}
    <p role="status">{verified ? 'Conector verificado en esta sesión' : 'Agente sin verificar'}</p>
    {verified && status?.agent_model && <p>Modelo configurado para nuevos agentes <code>{status.agent_model}</code></p>}
    {error && <p role="alert">{error}</p>}
    {status?.ready && <>
      {desktopRecipe && <>
        <p>Un chat sin acceso local no puede usar el conector MCP de este equipo. Para Docker o WSL, elige API si el cliente puede acceder a esta instancia.</p>
        <label className="field">Método de conexión
          <select value={method} onChange={changeMethod}>
            <option value="mcp">MCP</option>
            <option value="api">API</option>
          </select>
        </label>
      </>}
      <details open>
        <summary>Instrucciones de conexión</summary>
        {recipe ? <>
          <p>Las rutas son las predeterminadas. Usa la ruta real si instalaste LOCO en otra carpeta.</p>
          {provider === 'other'
            ? <p>Configura stdio en el equipo de LOCO y coloca el ejecutable y los argumentos en los campos de tu cliente.</p>
            : <p>Ejecuta el comando {status.platform === 'win32' ? 'en PowerShell, en el equipo de LOCO,' : 'en el equipo de LOCO'} y abre un chat nuevo.</p>}
          <CopyField key={recipe} text={recipe} label={provider === 'other' ? 'Copiar instrucciones' : 'Copiar comando'} />
          {provider === 'hermes' && <p>Si no aparecen las herramientas, reinicia Hermes o comprueba el conector con <code>hermes mcp test loco</code>.</p>}
        </> : useExplicitApi ? <>
          <label className="field">URL de la API
            <input type="url" required value={apiUrl} onChange={changeApiUrl}
              aria-invalid={Boolean(apiUrl && !apiAddress)} />
          </label>
          <p>Escribe la dirección HTTP o HTTPS de esta instancia accesible desde el cliente, sin credenciales, parámetros de consulta ni fragmento.</p>
        </> : <>
          <p>Usa un agente que pueda acceder a la API de esta instancia{base && <>. URL de la interfaz para la API <code>{base}</code></>}.</p>
          <p>Desde otro equipo o contenedor, comprueba qué dirección de esta instancia puede alcanzar el agente. Una dirección de loopback apunta al entorno donde se ejecuta el cliente.</p>
        </>}
      </details>
      <button type="button" disabled={busy || !canCreateChallenge} onClick={createChallenge}>Generar prueba</button>
      {code && <>
        <CopyField key={code} label="Copiar prueba para el agente" text={prompt} />
        <button type="button" onClick={refreshChallenge}>Verificar respuesta</button>
      </>}
    </>}
  </section>
}

function ImageFilters({ query, onQuery, order, onOrder, disabled, total, count }) {
  const search = useRef(null)
  if (total === 0) {
    return <span role="status" className="image-picker__status">0 de 0 imágenes</span>
  }

  return (
    <>
      <div className="image-picker__toolbar">
        <label className="field image-picker__search">
          <span>Buscar imágenes</span>
          <input
            ref={search}
            type="search"
            placeholder="Nombre o ID"
            value={query}
            onChange={event => onQuery(event.currentTarget.value)}
            disabled={disabled}
          />
        </label>
        <label className="field">
          <span>Ordenar imágenes</span>
          <select
            value={order}
            onChange={event => onOrder(event.currentTarget.value)}
            disabled={disabled}
          >
            <option value="original">Orden original</option>
            <option value="asc">Nombre A-Z</option>
            <option value="desc">Nombre Z-A</option>
          </select>
        </label>
        <button
          className="image-picker__clear"
          type="button"
          onClick={() => {
            onQuery('')
            search.current?.focus()
          }}
          disabled={disabled || !query}
        >
          Limpiar búsqueda
        </button>
      </div>
      <div className="image-picker__status" role="status">
        {count === 0 && 'Sin coincidencias · '}
        {count} de {total} {total === 1 ? 'imagen' : 'imágenes'}
      </div>
    </>
  )
}

export default function AgentFlow({ project, images = EMPTY_IMAGES, libraryRequestId = 0, activeImageId, onImport, onOpenProject, onOpenStage }) {
  const projectId = project?.project_id
  const [provisionalImport, setProvisionalImport] = useState(null)
  const isProvisionalImportPending = provisionalImport &&
    libraryRequestId < provisionalImport.reconcileFrom
  if (provisionalImport && !isProvisionalImportPending) {
    setProvisionalImport(null)
  }
  const available = projectId
    ? images.filter(im => Array.isArray(im.project_ids) && im.project_ids.includes(projectId))
    : []
  if (projectId && isProvisionalImportPending && !available.some(im => im.image_id === provisionalImport.imageId)) {
    const { imageId } = provisionalImport
    available.push({ image_id: imageId, image_name: imageId })
  }
  const [selected, setSelected] = useState(() => available.some(im => im.image_id === activeImageId) ? activeImageId : '')
  const [query, setQuery] = useState('')
  const [order, setOrder] = useState('original')
  const [file, setFile] = useState(null)
  const [busy, setBusy] = useState(false)
  const [opening, setOpening] = useState(false)
  const [error, setError] = useState('')
  const selectedImage = available.find(im => im.image_id === selected)
  const selectedId = selectedImage?.image_id || ''

  const total = available.length
  const matches = visibleImages(available, query, order)
  const outside = selectedImage && !matches.includes(selectedImage) ? selectedImage : null
  const imageControlsDisabled = total === 0 || busy || opening

  async function upload(event) {
    event.preventDefault()
    if (!file || !projectId || busy || opening) return
    setBusy(true)
    setError('')
    try {
      const confirmedImport = await onImport(file, projectId)
      setProvisionalImport(confirmedImport)
      setSelected(confirmedImport.imageId)
      setQuery('')
      setFile(null)
    } catch (err) {
      setError(`No se pudo importar: ${err.message}`)
    } finally {
      setBusy(false)
    }
  }

  return <section aria-label="Flujo del agente">
    <h2>Flujo del agente</h2>
    <div className="agent-flow">
      <div className="agent-flow-side">
        <AgentConnectionGuide />
        <section className="card">
          <h3>2. Elige la imagen</h3>
          {projectId ? <p>Proyecto: {project.name || projectId}</p>
            : <button type="button" onClick={onOpenProject}>Elegir proyecto</button>}
          <div className="image-picker">
            {projectId && <ImageFilters
              query={query}
              onQuery={setQuery}
              order={order}
              onOrder={setOrder}
              disabled={imageControlsDisabled}
              total={total}
              count={matches.length}
            />}
            <label className="field">Imagen guardada
              <select
                value={selectedId}
                onChange={e => setSelected(e.target.value)}
                disabled={imageControlsDisabled}
              >
                <option value="">Selecciona una imagen</option>
                {outside && (
                  <option value={outside.image_id}>
                    {outside.image_name || outside.image_id} (fuera del filtro)
                  </option>
                )}
                {matches.map(image => (
                  <option key={image.image_id} value={image.image_id}>
                    {image.image_name || image.image_id}
                  </option>
                ))}
              </select>
            </label>
          </div>
          <form onSubmit={upload}>
            <label className="field">Archivo de imagen
              <input type="file" accept=".tif,.tiff,.png,.jpg,.jpeg,.bmp" disabled={!projectId || busy || opening}
                onChange={e => { setFile(e.currentTarget.files[0] || null); e.currentTarget.value = '' }} />
            </label>
            {file && <p>{file.name}</p>}
            <button type="submit" disabled={!projectId || !file || busy || opening}>{busy ? 'Guardando…' : 'Cargar imagen'}</button>
          </form>
          {error && <p role="alert">{error}</p>}
          {selectedId && <>
            <p>Comprueba que el agente tiene acceso a LOCO. Pega el pedido en el chat del agente. La carga en LOCO no inicia el procesamiento.</p>
            <CopyField key={selectedId} label="Copiar pedido para el agente" text={flowPrompt(projectId, selectedId)} />
          </>}
        </section>
      </div>
      <FlowProgress projectId={projectId} imageId={selectedId} onOpenStage={onOpenStage} opening={opening} setOpening={setOpening} importing={busy} />
    </div>
  </section>
}

export function FlowProgress({ projectId, imageId, ...props }) {
  return <ScopedFlowProgress key={JSON.stringify([projectId, imageId])}
    projectId={projectId} imageId={imageId} {...props} />
}

function describeInputs(inputs = []) {
  return inputs.map(id => inputLabels[id]).filter(Boolean).join(', ')
}

function ScopedFlowProgress({ projectId, imageId, onOpenStage, opening, setOpening, importing }) {
  const [reading, setReading] = useState(null)
  const [stale, setStale] = useState(false)
  const [actionError, setActionError] = useState('')
  const [busy, setBusy] = useState(false)
  const openingRef = useRef(false)

  useEffect(() => {
    if (!projectId || !imageId) return
    const controller = new AbortController()
    const query = new URLSearchParams({ project_id: projectId, image_id: imageId })
    const stop = startFlowPolling({
      async read() {
        const data = await apiGet('/api/agent/flow?' + query, { signal: controller.signal, cache: 'no-store' })
        if (data?.project_id !== projectId || data?.image_id !== imageId) {
          throw new Error('LOCO respondió con otro proyecto o imagen.')
        }
        return data
      },
      accept(snapshot) {
        setReading({ snapshot, at: new Date() })
        setStale(false)
      },
      fail: () => setStale(true),
    })
    return () => {
      stop()
      controller.abort()
    }
  }, [projectId, imageId])

  const snapshot = reading?.snapshot
  const activity = stale ? null : snapshot?.activity
  const items = stagesFor(stale && snapshot ? { ...snapshot, activity: null } : snapshot)
  const reported = items.find(item => item.active)
  const reportedInputs = describeInputs(activity?.inputs)
  let announcement = 'Sin actividad reciente reportada'
  if (reported) {
    announcement = [reported.title, reported.active, reportedInputs].filter(Boolean).join(' · ')
  } else if (activity?.state === 'done') {
    announcement = ['Últimos insumos reportados', reportedInputs].filter(Boolean).join(' · ')
  }

  function unavailable(item) {
    return !snapshot || !onOpenStage || (opening ?? busy) || importing || stale
      || (item.id === 'diameters' && !snapshot.saved?.run_id)
      || (item.id === 'analysis' && !snapshot.saved?.counts?.registrados)
  }

  async function open(item) {
    if (openingRef.current || unavailable(item)) return
    openingRef.current = true
    const updateOpening = setOpening ?? setBusy
    updateOpening(true)
    setActionError('')
    try {
      await onOpenStage(item, snapshot)
    } catch (error) {
      setActionError(`No se pudo abrir la etapa ${item.title}. ${error.message}`)
    } finally {
      openingRef.current = false
      updateOpening(false)
    }
  }

  return <section className="card">
    <h3>3. Sigue el proceso</h3>
    {snapshot?.image?.overview_url && <img
      src={API_BASE + snapshot.image.overview_url}
      alt="Vista general de la imagen de trabajo"
      className="agent-flow-preview"
    />}
    {snapshot && <p>ID: <code>{imageId}</code></p>}
    {stale && <p role="alert">Datos sin actualizar. LOCO volverá a intentarlo.</p>}
    {actionError && <p role="alert">{actionError}</p>}
    {reading && <p className="small">Última lectura: {reading.at.toLocaleTimeString()}</p>}
    <p role="status">{announcement}</p>
    <ol className="agent-flow-steps">
      {items.map(item => {
        const inputs = describeInputs(item.inputs)
        return <li key={item.id} aria-current={item.active && activity?.state === 'running' ? 'step' : undefined}>
          <h4>{item.title}</h4>
          <p><strong>{item.status}</strong></p>
          {item.active && <p>{item.active}</p>}
          <p>{item.description}</p>
          {item.detail && <p>{item.detail}</p>}
          {inputs && <p>{activity?.state === 'done' ? 'Últimos insumos reportados' : 'El agente reportó que cargó'}: {inputs}</p>}
          <button type="button" onClick={() => open(item)} disabled={unavailable(item)}>Abrir {item.title}</button>
        </li>
      })}
    </ol>
  </section>
}
