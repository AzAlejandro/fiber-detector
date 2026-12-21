import re
from collections import OrderedDict
from secrets import token_hex
from threading import Lock
from time import monotonic
from typing import Annotated, Literal

from fastapi import APIRouter, HTTPException, Query, Request, Response
from pydantic import BaseModel, ConfigDict, Field

from .agent_masks import ROOT as MASK_ROOT, masks_for
from .agent_worklist import optional, summarize_saved_image
from .paths import OUTPUT_ROOT as ROOT

router = APIRouter(prefix='/api/agent', tags=['Modo agente'])
ID_PATTERN = r'^[A-Za-z0-9_-]{1,160}$'
ImageID = Annotated[str, Query(pattern=ID_PATTERN)]
ProjectID = Annotated[str, Query(min_length=1, max_length=160)]
CHECK_CODE_PATTERN = re.compile(r'[a-f0-9]{32}')
CHECK_HEADERS = {'Cache-Control': 'no-store'}
_checks: OrderedDict[str, tuple[float, bool]] = OrderedDict()
_activity = OrderedDict()
_guard = Lock()

Stage = Literal['image', 'calibration', 'scribbles', 'mask', 'circles', 'edges', 'diameters', 'analysis']
Input = Literal['overview', 'crop', 'scale', 'skill', 'targets', 'mask', 'circles', 'contacts', 'measurements']


class FlowActivity(BaseModel):
    model_config = ConfigDict(extra='forbid')

    project_id: str = Field(min_length=1, max_length=160)
    image_id: str = Field(pattern=ID_PATTERN)
    stage: Stage
    state: Literal['running', 'done', 'failed']
    inputs: list[Input] = Field(default_factory=list, max_length=9)
    token: str | None = Field(None, pattern=r'^[a-f0-9]{32}$')


def scoped_image(project_id, image_id):
    folder = ROOT / 'library' / image_id
    meta = optional(folder / 'meta.json')
    if (meta.get('image_id') != image_id or project_id not in meta.get('project_ids', [])
            or not (folder / 'image.png').is_file()):
        raise HTTPException(404, 'La imagen no está guardada en este proyecto.')
    return meta


def live_activity(project_id, image_id):
    with _guard:
        expires, _, value = _activity.get((project_id, image_id), (0, None, None))
        return value if monotonic() < expires else None


@router.post('/flow/activity')
def report_activity(event: FlowActivity):
    scoped_image(event.project_id, event.image_id)
    key = (event.project_id, event.image_id)
    with _guard:
        now = monotonic()
        expires, previous, value = _activity.get(key, (0, None, None))
        running = value is not None and now < expires and value['state'] == 'running'
        if event.token:
            if not running or previous != event.token:
                raise HTTPException(409, 'El seguimiento anterior terminó o venció.')
            token = previous
        else:
            if running or event.state != 'running':
                raise HTTPException(409, 'Ya hay seguimiento o falta iniciarlo.')
            token = token_hex(16)

        by_stage = dict(value['inputs_by_stage']) if event.token else {}
        inputs = list(dict.fromkeys([*by_stage.get(event.stage, []), *event.inputs]))
        if inputs:
            by_stage[event.stage] = inputs
        _activity[key] = (now + 180, token, dict(stage=event.stage, state=event.state,
                                                inputs=inputs, inputs_by_stage=by_stage))
        _activity.move_to_end(key)
        if len(_activity) > 256:
            _activity.popitem(last=False)
    return dict(token=token)


def saved_artifacts(project_id, meta):
    summary = summarize_saved_image(project_id, meta, ROOT)
    masks = masks_for(meta['image_id'], project_id, ROOT / MASK_ROOT.name)
    linked = summary.get('scribble_mask_id')
    mask = next((item for item in masks if item['mask_id'] == linked), None) if linked else None
    if not summary['run_id'] and masks:
        mask = masks[0]
    scribbles = summary['pixeles_scribble'] if len(meta['project_ids']) == 1 else {}
    if mask and mask.get('counts'):
        counts = mask['counts']
        scribbles = dict(n_fg=counts['fiber'], n_halo=counts['halo'], n_bg=counts['background'])
    return dict(scale=summary['escala'], scribbles=scribbles,
                mask_id=mask['mask_id'] if mask else None, mask_source=summary.get('mascara'),
                run_id=summary['run_id'], circles=summary.get('circulos', 0), counts=summary.get('estados', {}))


@router.get('/flow')
def flow(response: Response, project_id: ProjectID, image_id: ImageID):
    meta = scoped_image(project_id, image_id)
    h, w = meta.get('shape_hw') or (None, None)
    response.headers['Cache-Control'] = 'no-store'
    return dict(project_id=project_id, image_id=image_id,
                image=dict(name=meta['image_name'], width=w, height=h,
                           overview_url=f'/api/agent/images/{image_id}/overview'),
                saved=saved_artifacts(project_id, meta),
                activity=live_activity(project_id, image_id))


@router.post('/flow/check', status_code=201)
def start_check(response: Response):
    response.headers.update(CHECK_HEADERS)
    code = token_hex(16)
    with _guard:
        _checks[code] = (monotonic() + 300, False)
        if len(_checks) > 128:
            _checks.popitem(last=False)
    return dict(code=code)


@router.get('/flow/check/{code}')
@router.post('/flow/check/{code}')
def check_client(code: str, request: Request, response: Response):
    if not CHECK_CODE_PATTERN.fullmatch(code):
        raise HTTPException(422, 'Código de prueba de conexión inválido.', headers=CHECK_HEADERS)

    with _guard:
        expiration, verified = _checks.get(code, (0, False))
        if monotonic() >= expiration:
            _checks.pop(code, None)
            raise HTTPException(404, 'Prueba de conexión vencida o desconocida.', headers=CHECK_HEADERS)
        if request.method == 'POST':
            verified = True
            _checks[code] = (expiration, verified)

    response.headers.update(CHECK_HEADERS)
    return dict(verified=verified)
