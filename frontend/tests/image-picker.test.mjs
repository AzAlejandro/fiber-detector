import assert from 'node:assert/strict'
import test from 'node:test'
import { visibleImages } from '../src/agentFlow.mjs'

const images = Object.freeze([
  { image_id: '2a', image_name: 'Élan 2' },
  { image_id: '10', image_name: 'Élan 10' },
  { image_id: '2b', image_name: 'Élan 2' },
].map(image => Object.freeze(image)))

function ids(query, order) {
  return visibleImages(images, query, order).map(image => image.image_id)
}

test('search matches names and IDs regardless of accents, case and outer spaces', () => {
  assert.deepEqual(ids('  ELAN ', 'original'), ['2a', '10', '2b'])
  assert.deepEqual(ids('  2B ', 'asc'), ['2b'])
  assert.deepEqual(ids('e\u0301lan 10', 'desc'), ['10'])
  assert.deepEqual(ids('zzz', 'original'), [])
  assert.deepEqual(visibleImages([], '', 'original'), [])
})

test('natural ordering keeps ties stable in both directions and preserves library order', () => {
  assert.deepEqual(ids(' ', 'asc'), ['2a', '2b', '10'])
  assert.deepEqual(ids('', 'desc'), ['10', '2a', '2b'])
  assert.deepEqual(ids('Élan 2', 'desc'), ['2a', '2b'])
  assert.deepEqual(ids('', 'original'), ['2a', '10', '2b'])
})

test('images without a name remain searchable and sort by ID', () => {
  const unnamed = [{ image_id: 'X10' }, { image_id: 'X2', image_name: '' }]
  assert.deepEqual(visibleImages(unnamed, 'x', 'asc'), [unnamed[1], unnamed[0]])
})

const fibers = Object.freeze([
  { image_id: 'sample-alpha', image_name: 'Fibra Ázul 12' },
  { image_id: 'sample-beta', image_name: 'Fibra azul 2' },
].map(image => Object.freeze(image)))

test('search matches every term in any order across an image name and ID', () => {
  const [twelve] = fibers
  assert.deepEqual(visibleImages(fibers, '12 azul', 'original'), [twelve])
  assert.deepEqual(visibleImages(fibers, 'azul 12', 'original'), [twelve])
  assert.deepEqual(visibleImages(fibers, '  12   AZÚL  ', 'original'), [twelve])
  assert.deepEqual(visibleImages(fibers, '  ÁLPhA\tazul  ', 'original'), [twelve])
  assert.deepEqual(visibleImages(fibers, 'azul alpha', 'original'), [twelve])
})

test('search rejects missing terms and terms found only on another image', () => {
  assert.deepEqual(visibleImages(fibers, '12 inexistente', 'original'), [])
  assert.deepEqual(visibleImages(fibers, '12 beta', 'original'), [])
  assert.deepEqual(visibleImages(fibers, 'alpha beta', 'original'), [])
})

test('a number may match the ID even if the name contains a different number', () => {
  const other = { image_id: 'IMG_ABC__508058c5d912', image_name: 'Fibra azul 2' }
  const library = Object.freeze([fibers[0], other])
  assert.deepEqual(visibleImages(library, '12 azul', 'asc'), [other, fibers[0]])
  assert.deepEqual(visibleImages(library, 'azul 12', 'original'), library)
})
