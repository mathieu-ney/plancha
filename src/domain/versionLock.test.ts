import { describe, expect, it } from 'vitest'
import { isEditable, versionEditState } from './versionLock'

describe('verrou des versions du plan (décision 4)', () => {
  it('le brouillon est toujours modifiable, même avec du staffing', () => {
    const s = versionEditState({ status: 'draft', isLatest: true, projectStarted: true })
    expect(s).toBe('draft')
    expect(isEditable(s)).toBe(true)
  })

  it('la référence reste modifiable tant que le projet n’a ni staffing ni réalisé', () => {
    const s = versionEditState({ status: 'saved', isLatest: true, projectStarted: false })
    expect(s).toBe('open')
    expect(isEditable(s)).toBe(true)
  })

  it('la référence est figée dès le premier staffing ou réalisé', () => {
    const s = versionEditState({ status: 'saved', isLatest: true, projectStarted: true })
    expect(s).toBe('frozen')
    expect(isEditable(s)).toBe(false)
  })

  it('une version suivie d’une autre (brouillon compris) est figée', () => {
    expect(versionEditState({ status: 'saved', isLatest: false, projectStarted: false })).toBe('archived')
    expect(isEditable('archived')).toBe(false)
  })
})
