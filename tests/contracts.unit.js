import { test } from 'node:test'
import assert from 'node:assert/strict'
import { catalogue, depositRate, money, slug, timezone } from '@reset/contracts'

test('the approved catalogue uses unique service slugs and aligned durations',()=>{
  const all=catalogue.flatMap(([,entries])=>entries)
  assert.equal(all.length,13)
  assert.equal(new Set(all.map(([name])=>slug(name))).size,13)
  for (const [,duration,price] of all) {
    assert.equal(duration%15,0)
    assert.equal(Number.isInteger(price*100*depositRate/100),true)
  }
  assert.equal(depositRate,25)
  assert.equal(money(93750).replace(/\s/g,''),'₦937.50')
})
test('Lagos display retains the UTC+1 date boundary',()=>{
  const display=new Intl.DateTimeFormat('sv-SE',{dateStyle:'short',timeZone:timezone})
  assert.equal(display.format(new Date('2026-11-25T23:15:00Z')),'2026-11-26')
})
