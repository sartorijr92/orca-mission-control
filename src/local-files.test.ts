import { assert, test } from 'orca/testing'
import { lastModelIn, mascotFileFor } from './local-files'

test('a transcript names its model; the last one wins and synthetic ones are skipped', () => {
  const text = [
    '{"message":{"model":"claude-sonnet-5-5"}}',
    '{"message":{"model":"claude-opus-5-5","content":"…"}}',
    '{"message":{"model":"<synthetic>"}}'
  ].join('\n')
  assert.equal(lastModelIn(text), 'claude-opus-5-5')
  assert.equal(lastModelIn('{"type":"user"}'), null)
})

test('a mascot id finds its render, not its rim', () => {
  const files = ['M1-rim-BEEC6PM6.webp', 'M1-sDbSwTCj.svg', 'M1-Rn-rG_Np.webp', 'M10-x.webp']
  assert.equal(mascotFileFor('M1', files), 'M1-Rn-rG_Np.webp')
  assert.equal(mascotFileFor('Z9', files), null)
  assert.equal(mascotFileFor('../x', files), null)
})
