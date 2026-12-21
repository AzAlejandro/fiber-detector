import json
import re
from collections import OrderedDict
from contextlib import closing
from importlib import metadata

import httpx
import pytest
from fastapi.testclient import TestClient

from backend import agent_flow, agent_masks
from backend.main import app


def test_exact_image(tmp_path, monkeypatch):
    monkeypatch.setattr(agent_flow, 'ROOT', tmp_path)
    folder = tmp_path / 'library' / 'im'
    folder.mkdir(parents=True)
    (folder / 'meta.json').write_text(json.dumps({
        'image_id': 'im',
        'image_name': 'muestra.png',
        'project_ids': ['demo'],
        'shape_hw': [64, 96],
    }), encoding='utf-8')
    (folder / 'image.png').touch()

    client = TestClient(app)
    url = '/api/agent/flow'
    params = {'project_id': 'demo', 'image_id': 'im'}
    response = client.get(url, params=params)
    assert response.status_code == 200
    assert response.json() == {
        'project_id': 'demo',
        'image_id': 'im',
        'activity': None,
        'image': {
            'name': 'muestra.png',
            'width': 96,
            'height': 64,
            'overview_url': '/api/agent/images/im/overview',
        },
        'saved': {
            'scale': None,
            'scribbles': {},
            'mask_id': None,
            'mask_source': None,
            'run_id': None,
            'circles': 0,
            'counts': {},
        },
    }
    assert response.headers['Cache-Control'] == 'no-store'

    assert client.get(url, params={**params, 'image_id': 'muestra.png'}).status_code == 422
    other_project = client.get(url, params={**params, 'project_id': 'otro'})
    assert other_project.status_code == 404
    assert other_project.json() == {'detail': 'La imagen no está guardada en este proyecto.'}
    assert client.get(url, params={**params, 'image_id': 'unknown'}).status_code == 404
    assert client.get(url, params={'project_id': 'demo'}).status_code == 422
    assert client.get(url, params={'image_id': 'im'}).status_code == 422


def put(path, data):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(data), encoding='utf-8')


def test_saved_snapshot(tmp_path, monkeypatch):
    monkeypatch.setattr(agent_flow, 'ROOT', tmp_path)
    folder = tmp_path / 'library' / 'im'
    put(folder / 'meta.json', dict(
        image_id='im', image_name='muestra.png', project_ids=['demo', 'otro'],
        shape_hw=[64, 96],
    ))
    (folder / 'image.png').touch()
    put(tmp_path / 'drafts' / 'im' / 'modelo' / 'meta.json', dict(n_fg=4, n_halo=2, n_bg=8))
    put(tmp_path / 'calibration' / 'im.json', dict(unit_per_px=2, unit='nm'))

    runs = tmp_path / 'agent_runs'
    run_id = 'a' * 32
    other_run_id = 'b' * 32
    put(runs / run_id / 'resultado.json', dict(
        run_id=run_id, project_id='demo', image_id='im', mask_source='scribble',
        scribble_mask_id='vieja', circles=[dict(id=1, x=25, y=30, radius_px=5)],
    ))
    put(runs / other_run_id / 'resultado.json', dict(
        run_id=other_run_id, project_id='otro', image_id='im', created_at='2099', circles=[],
    ))
    hidden_manifest = runs / '.pending' / 'resultado.json'
    hidden_manifest.parent.mkdir()
    hidden_manifest.write_text('{', encoding='utf-8')

    masks = tmp_path / agent_masks.ROOT.name
    put(masks / 'nueva' / 'mask.json', dict(
        project_id='demo', image_id='im', mask_id='nueva', created_at='2',
    ))
    put(masks / 'vieja' / 'mask.json', dict(
        project_id='demo', image_id='im', mask_id='vieja', created_at='1',
        counts=dict(fiber=4, halo=2, background=8),
    ))

    before = fixture_files(tmp_path)
    client = TestClient(app)
    response = client.get('/api/agent/flow', params={'project_id': 'demo', 'image_id': 'im'})
    assert response.status_code == 200
    saved = response.json()['saved']
    assert saved['run_id'] == run_id
    assert saved['circles'] == 1
    assert saved['counts'] == {'marcar_bordes': 1}
    assert saved['mask_id'] == 'vieja'
    assert saved['mask_source'] == 'scribble'
    assert saved['scribbles'] == {'n_fg': 4, 'n_halo': 2, 'n_bg': 8}
    assert saved['scale'] == {'valor_por_px': 2, 'unidad': 'nm'}

    other = client.get('/api/agent/flow', params={'project_id': 'otro', 'image_id': 'im'})
    assert other.status_code == 200
    assert other.json()['saved']['scribbles'] == {}
    assert fixture_files(tmp_path) == before


def fixture_files(root):
    return {path.relative_to(root): (path.stat().st_mtime_ns, path.read_bytes())
            for path in root.rglob('*') if path.is_file()}


def test_detector_run_with_no_circles(tmp_path, monkeypatch):
    monkeypatch.setattr(agent_flow, 'ROOT', tmp_path)
    folder = tmp_path / 'library' / 'im'
    put(folder / 'meta.json', dict(
        image_id='im', image_name='muestra.png', project_ids=['demo'], shape_hw=[64, 96],
    ))
    (folder / 'image.png').touch()
    run_id = 'd' * 32
    put(tmp_path / 'agent_runs' / run_id / 'resultado.json', dict(
        run_id=run_id, project_id='demo', image_id='im', mask_source='agente',
        created_at='1', circles=[],
    ))
    put(tmp_path / agent_masks.ROOT.name / 'nueva' / 'mask.json', dict(
        project_id='demo', image_id='im', mask_id='nueva', created_at='2',
        counts=dict(fiber=4, halo=2, background=8),
    ))

    before = fixture_files(tmp_path)
    response = TestClient(app).get('/api/agent/flow', params={'project_id': 'demo', 'image_id': 'im'})
    assert response.status_code == 200
    assert response.json()['saved'] == {
        'scale': None,
        'scribbles': {},
        'mask_id': None,
        'mask_source': 'agente',
        'run_id': run_id,
        'circles': 0,
        'counts': {},
    }
    assert fixture_files(tmp_path) == before


def test_pairing_round_trip(monkeypatch):
    base = '/api/agent/flow/check'
    now = [100.0]
    monkeypatch.setattr(agent_flow, 'monotonic', lambda: now[0], raising=False)

    with closing(TestClient(app)) as client:
        created = client.post(base)
        assert created.status_code == 201
        assert created.headers['Cache-Control'] == 'no-store'
        code = created.json()['code']
        assert re.fullmatch(r'[a-f0-9]{32}', code)
        challenge = f'{base}/{code}'
        unknown = '0' * 32 if code != '0' * 32 else '1' * 32

        pending = client.get(challenge)
        assert pending.status_code == 200
        assert pending.headers['Cache-Control'] == 'no-store'
        assert pending.json() == {'verified': False}
        assert client.post(f'{base}/{unknown}').status_code == 404
        assert client.post(f'{base}/{"g" * 32}').status_code == 422
        assert client.get(challenge).json() == {'verified': False}

        now[0] += 299
        confirmed = client.post(challenge)
        assert confirmed.status_code == 200
        assert confirmed.headers['Cache-Control'] == 'no-store'
        assert confirmed.json() == {'verified': True}
        verified = client.get(challenge)
        assert verified.status_code == 200
        assert verified.headers['Cache-Control'] == 'no-store'
        assert verified.json() == {'verified': True}

        now[0] += 1
        assert client.get(challenge).status_code == 404
        assert client.post(challenge).status_code == 404


def test_activity_is_scoped_and_expires(tmp_path, monkeypatch):
    monkeypatch.setattr(agent_flow, 'ROOT', tmp_path)
    if hasattr(agent_flow, '_activity'):
        monkeypatch.setattr(agent_flow, '_activity', OrderedDict())
    now = [100.0]
    monkeypatch.setattr(agent_flow, 'monotonic', lambda: now[0])

    for image_id, projects in [('im', ['demo', 'otro']), ('im2', ['demo'])]:
        folder = tmp_path / 'library' / image_id
        put(folder / 'meta.json', dict(
            image_id=image_id, image_name=f'{image_id}.png', project_ids=projects,
            shape_hw=[64, 96],
        ))
        (folder / 'image.png').touch()
    put(tmp_path / 'calibration' / 'im.json', dict(unit_per_px=2, unit='nm'))
    before = fixture_files(tmp_path)
    paths_before = set(tmp_path.rglob('*'))

    url = '/api/agent/flow'
    scope = dict(project_id='demo', image_id='im')
    event = dict(**scope, stage='scribbles', state='running', inputs=['overview', 'skill'])
    with closing(TestClient(app)) as client:
        def snapshot(**overrides):
            response = client.get(url, params={**scope, **overrides})
            assert response.status_code == 200, response.text
            return response.json()

        def post(status=200, **overrides):
            response = client.post(f'{url}/activity', json={**event, **overrides})
            assert response.status_code == status, response.text
            return response.json()

        # Keep the first assertion on the public POST so the missing route is the RED failure.
        token = post()['token']
        assert re.fullmatch(r'[a-f0-9]{32}', token)
        initial = snapshot()
        assert initial['activity'] == dict(
            stage='scribbles', state='running', inputs=['overview', 'skill'],
            inputs_by_stage={'scribbles': ['overview', 'skill']},
        )
        assert initial['saved']['scale'] == {'valor_por_px': 2, 'unidad': 'nm'}
        assert initial['saved']['mask_id'] is None

        for invalid in (
            {'stage': 'unknown'}, {'state': 'finished'}, {'inputs': ['free text']},
            {'inputs': ['overview'] * 10}, {'prompt': 'extra field'},
            {'image_id': '../im'}, {'project_id': ''}, {'project_id': 'p' * 161},
            {'token': 'a' * 31}, {'token': 'g' * 32},
        ):
            post(422, **invalid)
        post(404, project_id='missing')
        post(404, image_id='missing')
        post(404, project_id='otro', image_id='im2')

        assert snapshot(project_id='otro')['activity'] is None
        assert snapshot(image_id='im2')['activity'] is None
        post(409, project_id='otro', token=token)
        post(409, image_id='im2', token=token)
        post(409)
        wrong_token = '0' * 32 if token != '0' * 32 else '1' * 32
        post(409, token=wrong_token)
        assert snapshot() == initial

        assert post(token=token, inputs=['skill', 'crop']) == {'token': token}
        post(token=token, stage='mask', inputs=['targets'])
        post(token=token, inputs=['scale'])
        assert snapshot()['activity'] == dict(
            stage='scribbles', state='running', inputs=['overview', 'skill', 'crop', 'scale'],
            inputs_by_stage={'scribbles': ['overview', 'skill', 'crop', 'scale'],
                             'mask': ['targets']},
        )
        post(token=token, stage='mask', state='done', inputs=['mask'])
        done = snapshot()
        assert done['activity']['state'] == 'done'
        assert done['activity']['inputs'] == ['targets', 'mask']
        assert done['saved'] == initial['saved']
        post(409, token=token)
        post(409, state='done')

        failed_token = post()['token']
        post(409, token=token)
        post(token=failed_token, stage='mask', state='failed', inputs=[])
        assert snapshot()['activity'] == dict(
            stage='mask', state='failed', inputs=[],
            inputs_by_stage={'scribbles': ['overview', 'skill']},
        )
        post(409, token=failed_token)
        post(409, state='failed')

        running_token = post()['token']
        now[0] += 179
        assert snapshot()['activity']['state'] == 'running'
        post(token=running_token, inputs=['crop'])
        now[0] += 1
        assert snapshot()['activity']['inputs'] == ['overview', 'skill', 'crop']
        now[0] += 178
        assert snapshot()['activity']['state'] == 'running'
        now[0] += 1
        assert snapshot()['activity'] is None
        post(409, token=running_token)

        restarted_token = post(stage='mask', inputs=['targets'])['token']
        assert restarted_token != running_token
        post(409, token=running_token)
        assert snapshot()['activity'] == dict(
            stage='mask', state='running', inputs=['targets'],
            inputs_by_stage={'mask': ['targets']},
        )

        # Replace only the in-memory store to simulate a server restart.
        if hasattr(agent_flow, '_activity'):
            monkeypatch.setattr(agent_flow, '_activity', OrderedDict())
        assert snapshot()['activity'] is None
        assert snapshot()['saved'] == initial['saved']
        post(409, token=restarted_token)
        post()

    assert fixture_files(tmp_path) == before
    assert set(tmp_path.rglob('*')) == paths_before


def test_bridge_passes_connection_challenge(tmp_path, monkeypatch):
    import mcp

    from desktop import bridge

    print(f'MCP version {metadata.version("mcp")}, module {mcp.__file__}')
    registered_tools = {}
    monkeypatch.setattr(agent_flow, 'ROOT', tmp_path)
    monkeypatch.setattr(agent_flow, '_activity', OrderedDict())
    folder = tmp_path / 'library' / 'im'
    put(folder / 'meta.json', dict(
        image_id='im', image_name='muestra.png', project_ids=['demo'], shape_hw=[64, 96],
    ))
    (folder / 'image.png').touch()

    class FastMCPStub:
        def __init__(self, name, *, instructions):
            pass

        def tool(self):
            def register(tool):
                registered_tools[tool.__name__] = tool
                return tool
            return register

        def run(self, *, transport):
            pass

    snapshot_path = '/api/agent/flow'
    base = f'{snapshot_path}/check'
    activity_path = f'{snapshot_path}/activity'
    scope = dict(project_id='demo', image_id='im')
    event = dict(**scope, stage='scribbles', state='running', inputs=['overview', 'skill'])
    activity_supported = True
    requests = []
    with closing(TestClient(app)) as client:
        created = client.post(base)
        assert created.status_code == 201
        code = created.json()['code']
        challenge = f'{base}/{code}'

        def dispatch(request):
            requests.append((request.method, request.url.path))
            if not activity_supported and request.url.path == activity_path:
                return httpx.Response(404, json={'detail': 'Not Found'})
            headers = {}
            if 'content-type' in request.headers:
                headers['content-type'] = request.headers['content-type']
            response = client.request(
                request.method, request.url.raw_path.decode('ascii'),
                content=request.content, headers=headers,
            )
            return httpx.Response(response.status_code, json=response.json())

        transport = httpx.MockTransport(dispatch)
        with httpx.Client(transport=transport, base_url='http://loco') as bridge_client:
            monkeypatch.setattr(bridge, 'FastMCP', FastMCPStub)
            monkeypatch.setattr(bridge.httpx, 'Client', lambda **kwargs: bridge_client)
            bridge.run('http://loco')
            connect = registered_tools['conexion_loco']

            status = connect()
            assert status['ready'] is True
            assert client.get(challenge).json() == {'verified': False}
            with pytest.raises(ValueError):
                connect(codigo='g' * 32)
            assert client.get(challenge).json() == {'verified': False}
            assert connect(codigo=code) == status
            assert client.get(challenge).json() == {'verified': True}

            flow = registered_tools['flujo_loco']
            result = flow('POST', activity_path, event)
            token = result['token']
            assert re.fullmatch(r'[a-f0-9]{32}', token)
            snapshot = bridge_client.get(snapshot_path, params=scope).raise_for_status().json()
            assert snapshot['activity'] == dict(
                stage='scribbles', state='running', inputs=['overview', 'skill'],
                inputs_by_stage={'scribbles': ['overview', 'skill']},
            )

            requests.clear()
            for method, path in (
                ('GET', activity_path),
                ('PUT', activity_path),
                ('PUT', '/api/agent/runs'),
                ('POST', base),
                ('GET', '/api/unknown'),
                ('POST', '/api/unknown'),
            ):
                with pytest.raises(ValueError):
                    flow(method, path, event)
            assert requests == []

            activity_supported = False
            with pytest.raises(httpx.HTTPStatusError) as missing:
                flow('POST', activity_path, {**event, 'token': token, 'state': 'done'})
            assert missing.value.response.status_code == 404
            assert requests == [('POST', activity_path)]
            assert connect() == status
            assert bridge_client.get(snapshot_path, params=scope).raise_for_status().json() == snapshot


def test_no_desktop_recipe_in_dev(tmp_path, monkeypatch):
    import sys

    from backend import distribution

    guides = tmp_path / 'loco-inicio'
    review = tmp_path / 'loco-revision' / 'SKILL.md'
    monkeypatch.setattr(distribution, 'GUIDES', guides)
    monkeypatch.setattr(distribution, 'REVIEW_GUIDE', review)
    monkeypatch.setattr(distribution, 'list_projects', lambda: {'active_project_id': 'demo'})
    monkeypatch.setattr(distribution, 'AGENT_MODEL_PATH', tmp_path / 'agent-model.txt')

    with closing(TestClient(app)) as client:
        def connection():
            response = client.get('/api/agent/connection')
            assert response.status_code == 200
            return response.json()

        for ready in (False, True):
            if ready:
                for path in (guides / 'SKILL.md', guides / 'references/herramientas.md', review):
                    path.parent.mkdir(parents=True, exist_ok=True)
                    path.touch()
            monkeypatch.delenv('LOCO_DESKTOP', raising=False)
            dev = connection()
            assert dev['desktop'] is False
            assert dev['platform'] == sys.platform
            assert dev['ready'] is ready
            monkeypatch.setenv('LOCO_DESKTOP', '1')
            assert connection() == {**dev, 'desktop': True}
