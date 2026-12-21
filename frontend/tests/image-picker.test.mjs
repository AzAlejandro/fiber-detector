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
