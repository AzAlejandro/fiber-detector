# Referencia técnica de LOCO Detector

Instalación desde el código, detector por aprendizaje automático, rutas de la API y archivos de trabajo. Para usar la aplicación de escritorio, consulta la [guía de instalación y conexión](INSTALAR_ACTUALIZAR.md).

## Instalación de desarrollo en Windows

### Requisitos

| Herramienta | Versión mínima |
|---|---|
| Python | 3.10+ |
| Node.js | 18+ |
| npm | 9+ |

### Instalación paso a paso

```bat
git clone https://github.com/AzAlejandro/fiber-detector.git
cd fiber-detector
python -m venv venv
venv\Scripts\activate.bat
pip install -r requirements.txt
cd frontend
npm install
cd ..
```

### Arranque local en Windows

```bat
run_local.bat
```

### Arranque local manual

En la primera terminal, inicia el motor.

```bash
venv/Scripts/python app.py
```

En otra terminal PowerShell, conecta la interfaz a ese motor.

```powershell
cd frontend
$env:VITE_API_BASE = "http://127.0.0.1:8011"
npm run dev -- --port 5173 --host localhost
```

### Configuración de puertos

Los puertos se leen desde `.env` en la raíz del repo. No subas `.env` a Git.

```env
BACKEND_PORT=8011
BACKEND_HOST=127.0.0.1
FRONTEND_PORT=5173
FRONTEND_HOST=localhost
DEV_RELOAD=true
VITE_API_BASE=http://127.0.0.1:8011
```

Para diagnosticar puertos ocupados:

```powershell
.\tools\diagnose_ports.ps1
```

Para detener procesos locales del proyecto:

```powershell
.\tools\stop_servers.ps1
```

## Detector por aprendizaje automático

```text
Image -> Support Region -> Candidate Grid + Radii -> Feature Extraction
    -> Binary Model -> Multiclass Model -> Combined Filter
    -> Circle-NMS -> Spatial Filter -> Accepted Circles
    -> Diameter Measurement -> Calibration -> Distribution
```

| Paso | Descripción |
|---|---|
| Image | Imagen TEM cargada desde navegador o biblioteca. |
| Support Region | Región de soporte derivada desde máscara/scribbles aprobados. |
| Candidate Grid + Radii | Muestreo de centros y radios candidatos. |
| Feature Extraction | Extracción de patches, intensidad, gradientes y variables geométricas. |
| Binary Model | Clasificación inicial círculo válido / no válido. |
| Multiclass Model | Clasificación valid / crossing / other. |
| Combined Filter | Fusión de umbrales y criterios de aceptación. |
| Circle-NMS | Supresión de círculos redundantes mediante IoU/distancia. |
| Spatial Filter | Filtro espacial posterior para reducir falsos positivos. |
| Accepted Circles | Candidatos aceptados para revisión o medición. |
| Diameter Measurement | Medición por círculo, línea o máscara según método. |
| Calibration | Conversión px -> nm/um con escala por imagen. |
| Distribution | Métricas e histogramas exportables. |

## API local

La API corre por defecto en `http://127.0.0.1:8011`. En Docker se publica en el puerto configurado por `DOCKER_BACKEND_PORT`, normalmente `8011`.

### Agente conectado

| Método | Ruta | Uso |
|---|---|---|
| GET | `/api/agent/connection` | Diagnosticar el motor y consultar el proyecto activo y el modelo para nuevos agentes. `ready=true` corresponde al motor. |
| GET | `/api/agent/guide` | Leer las instrucciones de trabajo. Con `review=true` devuelve la guía de revisión. |
| POST | `/api/agent/images/import` | Importar una imagen. Con `project_id` e `independent_copy=true` crea una copia para ese ensayo. |
| GET | `/api/agent/worklist` | Consultar el trabajo guardado por proyecto e imagen. |

#### Flujo del agente

| Método | Ruta | Entrada y respuesta |
|---|---|---|
| GET | `/api/agent/flow` | Consulta con `project_id` e `image_id`. Devuelve `project_id`, `image_id`, `image`, `saved` y `activity`, con `Cache-Control: no-store`. |
| POST | `/api/agent/flow/activity` | Recibe un evento JSON para el par `project_id` e `image_id`. Devuelve `{"token": "…"}`. |
| POST | `/api/agent/flow/check` | Genera una prueba sin campos de entrada. Devuelve `201` con `{"code": "…"}`. |
| GET | `/api/agent/flow/check/{code}` | Lee `{"verified": false}` o `{"verified": true}` para un código vigente. |
| POST | `/api/agent/flow/check/{code}` | Marca un código vigente como verificado y devuelve `{"verified": true}`. |

**Resumen guardado.** `project_id` admite de 1 a 160 caracteres e `image_id` admite de 1 a 160 letras ASCII, dígitos, guiones o guiones bajos. En el resumen y en el registro de actividad se exige el ID exacto de biblioteca, pertenencia al proyecto y una copia `image.png` guardada. Si cualquiera falta, la API responde `404`. `image` contiene `name`, `width`, `height` y `overview_url`. `saved` contiene `scale` (`valor_por_px` y `unidad`, o `null`), `scribbles` (recuentos disponibles `n_fg`, `n_halo`, `n_bg`), `mask_id`, `mask_source`, `run_id`, `circles` y `counts` (estados presentes entre `marcar_bordes`, `medir`, `revisar`, `registrar` y `registrados`). Usa la última ejecución guardada del par y su máscara enlazada si está disponible. Cuando no hay ejecución, puede mostrar la máscara más reciente del par. Si la imagen pertenece a varios proyectos, omite los trazos del borrador compartido y usa los recuentos de la máscara seleccionada cuando existen. [Ámbito y resumen en el backend](../backend/agent_flow.py#L40-L46), [composición de la respuesta](../backend/agent_flow.py#L84-L109), [lectura de resultados guardados](../backend/agent_worklist.py#L131-L181).

**Actividad reportada.** El JSON exige `project_id`, `image_id`, `stage` y `state`. `stage` admite `image`, `calibration`, `scribbles`, `mask`, `circles`, `edges`, `diameters` y `analysis`. `state` admite `running`, `done` y `failed`. `inputs` es opcional, por defecto `[]`, y admite hasta nueve entradas entre `overview`, `crop`, `scale`, `skill`, `targets`, `mask`, `circles`, `contacts` y `measurements`. `token` es opcional y, si se envía como cadena, debe tener 32 caracteres hexadecimales en minúscula. Se rechazan campos extra. [Modelo del evento](../backend/agent_flow.py#L15-L37).

Inicia con `state=running` sin token. Los eventos posteriores necesitan el token devuelto y un seguimiento vigente en `running` para el mismo par. Un inicio cuando ya hay uno en curso, un intento de cierre sin token o una actualización con un token que no corresponde a un seguimiento en curso devuelven `409`. Cada evento aceptado renueva el TTL a 180 segundos. `done` y `failed` cierran el seguimiento, aunque el último estado sigue visible hasta vencer o ser reemplazado. La lectura devuelve `activity=null` si no hay actividad vigente. Si la hay, contiene `stage`, `state`, `inputs` e `inputs_by_stage`. Los insumos se acumulan sin duplicados por etapa durante el seguimiento. La actividad vive en memoria del proceso, con un máximo de 256 pares y expulsión del menos recientemente actualizado. La evidencia guardada se lee de los resultados de LOCO. [Registro y caducidad de actividad](../backend/agent_flow.py#L49-L81).

**Prueba de conexión.** Cada código tiene 32 caracteres hexadecimales en minúscula y vence 300 segundos después de generarse. Un `POST` válido puede repetirse hasta el vencimiento y conserva la expiración original. Un formato inválido devuelve `422`. Un código vencido, desconocido o expulsado devuelve `404`. Las rutas de la prueba envían `Cache-Control: no-store`. Se conservan hasta 128 códigos en la memoria del proceso, con expulsión por orden de creación. El ámbito es la instancia que generó el código, sin vínculo con proyecto, imagen o proveedor. La prueba confirma que el cliente llegó a esa instancia. [Creación y confirmación en el backend](../backend/agent_flow.py#L112-L139).

**Compatibilidad del puente MCP.** `conexion_loco()` conserva el diagnóstico de `/api/agent/connection`. Con `codigo`, obtiene primero el diagnóstico, valida el formato y confirma mediante `POST` solo si `ready` es verdadero. Si ese `POST` falla, el puente propaga el error HTTP. La herramienta devuelve el diagnóstico del motor y la UI lee `verified` por separado. Para las rutas nuevas, `flujo_loco` admite `POST /api/agent/flow/activity` y envía `parametros` como JSON. El resumen y los endpoints de la prueba quedan fuera de su lista de rutas admitidas. Se puede leer el resumen por HTTP y los clientes que solo usan el diagnóstico o consultan los resultados guardados pueden seguir haciéndolo sin emitir eventos. [Diagnóstico y confirmación en el puente](../desktop/bridge.py#L19-L28), [rutas permitidas y transporte](../desktop/bridge.py#L60-L82).

**Comportamiento de la interfaz.** La UI distingue el diagnóstico de la confirmación, sondea el código y muestra la verificación cuando recibe `verified: true`. Para el resumen consulta el par seleccionado y comprueba que los IDs de la respuesta coincidan. El sondeo espera tres segundos después de cada lectura. Si falla una lectura del resumen, la interfaz marca los datos como desactualizados, oculta la actividad en vivo y deshabilita la apertura de etapas hasta volver a leer. El estado guardado de una etapa se deriva de `saved`. `activity` se muestra como información reportada por el cliente. [Diagnóstico y sondeo del código](../frontend/src/components/AgentFlow.jsx#L113-L175), [lectura del resumen y apertura](../frontend/src/components/AgentFlow.jsx#L342-L422), [intervalo de sondeo](../frontend/src/agentFlow.mjs#L36-L57), [estados e insumos de la interfaz](../frontend/src/agentFlow.mjs#L73-L131), [destinos con contexto guardado](../frontend/src/App.jsx#L9397-L9455).

### Session & Image

| Method | Endpoint | Description |
|---|---|---|
| POST | `/api/session/new` | Create new session |
| POST | `/api/image/load` | Load image into session |
| GET | `/api/library/images` | List saved images |
| POST | `/api/library/load` | Load saved image |
| POST | `/api/library/delete` | Delete saved image |
| POST | `/api/local-images/upload-browser` | Upload browser-selected image |

### Projects & Tags

| Method | Endpoint | Description |
|---|---|---|
| GET | `/api/projects/list` | List projects and active project |
| POST | `/api/projects/upsert` | Create or update project |
| POST | `/api/projects/activate` | Activate project |
| POST | `/api/projects/delete` | Delete project metadata |
| GET | `/api/projects/images` | List images by project view |
| GET | `/api/projects/tag-catalog` | List structured tag catalog |
| POST | `/api/projects/image/update` | Update image project/tags |

### Scribbles

| Method | Endpoint | Description |
|---|---|---|
| POST | `/api/scribble/draft/save` | Save scribble draft |
| GET | `/api/scribble/draft/load` | Load scribble draft |
| POST | `/api/scribble/draft/clear` | Clear scribble draft |

### Experiments & Review

| Method | Endpoint | Description |
|---|---|---|
| GET | `/api/experiments/catalog` | List available experiments |
| POST | `/api/experiments/run` | Run single experiment |
| POST | `/api/experiments/run-batch` | Run batch experiments |
| GET | `/api/results/list` | List experiment results |
| GET | `/api/results/get` | Get result details |
| GET | `/api/results/mask-thumb` | Get mask thumbnail |
| POST | `/api/review/mark` | Mark run decision/tier |
| GET | `/api/review/list` | List review metadata |
| GET | `/api/reports/export` | Export reports |

### Assist Models

| Method | Endpoint | Description |
|---|---|---|
| GET | `/api/assist-models/dataset/images` | List trainable images |
| GET | `/api/assist-models/list` | List assist models |
| POST | `/api/assist-models/train` | Train assist model |
| POST | `/api/assist-models/set-default` | Set default assist model |
| POST | `/api/assist-models/update-meta` | Update model metadata |
| POST | `/api/assist-models/delete` | Delete assist model |
| POST | `/api/assist-models/predict` | Predict class probabilities |
| POST | `/api/assist-models/predict-mask` | Predict mask |

### Diameter Research

| Method | Endpoint | Description |
|---|---|---|
| POST | `/api/diameter-research/points/update` | Update diameter points |
| POST | `/api/diameter-research/points/save` | Save diameter points |
| GET | `/api/diameter-research/points/load` | Load diameter points |
| GET | `/api/diameter-research/points/list` | List point files |
| POST | `/api/diameter-research/run` | Run diameter measurement |
| GET | `/api/diameter-research/results/list` | List diameter results |
| GET | `/api/diameter-research/results/get` | Get diameter result details |
| GET | `/api/diameter-research/reports/export` | Export report |

### LOCO Dataset, Training & Detector

| Method | Endpoint | Description |
|---|---|---|
| GET | `/api/diameter-research/loco-dataset/circles/load` | Load LOCO dataset circles |
| POST | `/api/diameter-research/loco-dataset/circles/sync` | Sync LOCO dataset circles |
| POST | `/api/diameter-research/loco-dataset/features` | Extract dataset features |
| POST | `/api/diameter-research/loco-dataset/save` | Save LOCO dataset |
| POST | `/api/diameter-research/loco-dataset/augment/preview` | Preview augmentation |
| POST | `/api/diameter-research/loco-dataset/augment/apply` | Apply augmentation |
| POST | `/api/diameter-research/loco-training/train` | Train LOCO models |
| POST | `/api/diameter-research/loco-training/tune` | Tune LOCO model |
| GET | `/api/diameter-research/loco-training/saved-models` | List saved LOCO models |
| POST | `/api/diameter-research/loco-training/save-model` | Save LOCO model |
| POST | `/api/diameter-research/loco-training/test-circles` | Test circles with model |
| POST | `/api/diameter-research/loco-models/detect-base` | Run base detector |
| POST | `/api/diameter-research/loco-models/apply-threshold` | Apply threshold |
| POST | `/api/diameter-research/loco-models/apply-nms` | Apply NMS |
| POST | `/api/diameter-research/loco-models/apply-spatial` | Apply spatial filter |
| POST | `/api/diameter-research/loco-models/measure-accepted` | Measure accepted circles |

### Calibration & Analysis

| Method | Endpoint | Description |
|---|---|---|
| POST | `/api/diameter-research/calibration/save` | Save scale calibration |
| GET | `/api/diameter-research/calibration/load` | Load scale calibration |
| GET | `/api/diameter-research/measurements/summary-by-image` | Measurement summary per image |
| POST | `/api/diameter-research/measurements/save-from-run` | Save internal measurements |
| GET | `/api/diameter-research/measurements/query` | Query measurements |
| GET | `/api/diameter-research/analysis/list` | List saved analyses |
| POST | `/api/diameter-research/analysis/save` | Save analysis |
| GET | `/api/diameter-research/analysis/export/download` | Download analysis export |

### Project Transfer

| Method | Endpoint | Description |
|---|---|---|
| GET | `/api/project-transfer/catalog` | Inspect exportable categories |
| POST | `/api/project-transfer/export/prepare` | Prepare export ZIP |
| GET | `/api/project-transfer/export/download` | Download export ZIP |
| POST | `/api/project-transfer/import/inspect` | Inspect import ZIP |
| POST | `/api/project-transfer/import/start` | Start import job |
| GET | `/api/project-transfer/import/progress` | Poll import progress |
| POST | `/api/project-transfer/import/apply` | Legacy synchronous import |

### Validation

| Method | Endpoint | Description |
|---|---|---|
| POST | `/api/diameter-research/validation/case/upsert` | Create/update validation case |
| GET | `/api/diameter-research/validation/cases` | List validation cases |
| POST | `/api/diameter-research/validation/run-case` | Run validation case |
| GET | `/api/diameter-research/validation/export` | Export validation results |

## Archivos de trabajo

La distribución Docker persiste el trabajo en `outputs/`. Algunos flujos históricos y tests también usan `data/`.

```text
data/
├── calibration/          # Scale calibration files (*.json)
├── images/               # Loaded images
├── runs/                 # Diameter measurement runs
├── loco_dataset/         # LOCO training dataset
├── loco_training/        # Trained models
└── reports/              # Exported reports
```

```text
outputs/scribble_research/
├── library/              # Copias registradas de imágenes y metadata
├── projects/             # Proyectos, tags y proyecto activo
├── drafts/               # Scribbles guardados
├── runs/                 # Experimentos Scribble completos
├── assist_models/        # Modelos de asistencia Scribble
└── diameter_research/    # Dataset LOCO, modelos LOCO, mediciones y análisis
```

## Pruebas

Desde la raíz del repositorio, con el entorno Python activo, ejecuta `python -m pytest -q tests`.
