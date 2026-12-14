import { expect, test } from 'vitest'
import {
  GENERATIONS, defaultGeneration, generationBySlug, lockSupportsEntries, poolSupports, schemaHasDocument
} from './contracts'

test('each network numbers its generations from 1 — this build has exactly one, and it takes writes', () => {
  expect(GENERATIONS.map(ref => ref.slug)).toEqual(['v1'])
  expect(defaultGeneration.slug).toBe('v1')
  expect(defaultGeneration.canWrite).toBe(true)
})

test('a generation the list does not carry is null, not a silent fallback', () => {
  expect(generationBySlug('v2')).toBeNull()
  expect(generationBySlug('v1')).toBe(GENERATIONS[0] ?? null)
})

test('the current generation declares every type the shared queries read', () => {
  const [ref] = GENERATIONS
  const types = ['pool', 'join', 'lock', 'lock_v2', 'consent', 'funding', 'feeFunding', 'feedback', 'message', 'vote', 'poolMeta', 'release']
  for (const type of types) expect(schemaHasDocument(ref.schema, type), type).toBe(true)
})

test('schemaHasDocument gates a type the deployed contract does not declare', () => {
  expect(schemaHasDocument(GENERATIONS[0].schema, 'chatKey')).toBe(false)
})

test('the current generation exposes every capability the schema backs', () => {
  const [ref] = GENERATIONS
  expect(ref.archivedPool).toBe(true)
  expect(ref.entryFee).toBe(true)
  expect(ref.relock).toBe(true)
  expect(ref.release).toBe(true)
})

test('the lock packs its shares as strings — the protocol rejects arrays of objects', () => {
  const properties = (GENERATIONS[0].schema.lock as { properties: Record<string, { type: string, items: { type: string } }> }).properties
  expect(properties.entries.type).toBe('array')
  expect(properties.entries.items.type).toBe('string')
  expect(lockSupportsEntries(GENERATIONS[0])).toBe(true)
})

test('the current pool document has no service field — the address is set with a ProUpServTx after registration', () => {
  expect(poolSupports(GENERATIONS[0], 'service')).toBe(false)
})
