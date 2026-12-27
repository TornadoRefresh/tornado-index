'use strict'
// Shows the published manifests, no event data is loaded. The status comes from the same client as in the apps, which checks the
// signature. The file list is read from the manifests as they are.
;(async () => {
  const $ = (id) => document.getElementById(id)
  const number = (n) => n.toLocaleString('en-US')
  const utc = (seconds) => new Date(seconds * 1000).toISOString().slice(0, 16).replace('T', ' ')
  const state = (text, kind) => {
    $('state').textContent = text
    $('state').className = kind
  }

  const size = (bytes) => (bytes < 1e6 ? `${number(Math.ceil(bytes / 1e3))} kB` : `${(bytes / 1e6).toFixed(1)} MB`)
  const add = (parent, tag, text = '') => {
    const element = parent.appendChild(document.createElement(tag))
    element.textContent = text
    return element
  }
  const link = (parent, path) => {
    const a = add(parent, 'a', path)
    a.href = path
    a.download = ''
  }

  const packs = {
    pools: 'Deposits and withdrawals of all pools',
    notes: 'Encrypted notes and note accounts',
    relayers: 'Relayer registry',
    governance: 'Governance'
  }

  async function listFiles() {
    const manifests = await Promise.all(
      Object.keys(packs).map(async (pack) => {
        const response = await fetch(`${pack}/manifest.jsonl`, { cache: 'no-store' })
        if (!response.ok) throw new Error(`${pack}: HTTP ${response.status}`)
        return JSON.parse((await response.text()).split('\n')[0])
      })
    )
    for (const { pack, files } of manifests) {
      const list = Object.entries(files).flatMap(([dataset, refs]) =>
        refs.map(({ bytes, sha256 }, i) => ({ path: `${pack}/${dataset}-${i}-${sha256.slice(0, 16)}.gz`, bytes, sha256 }))
      )
      const total = list.reduce((sum, { bytes }) => sum + bytes, 0)

      const details = add($('files'), 'details')
      const summary = add(details, 'summary', `${packs[pack]} `)
      add(summary, 'span', `(${number(list.length)} ${list.length === 1 ? 'file' : 'files'}, ${size(total)} unpacked)`)
      link(add(details, 'p', 'Manifest: '), `${pack}/manifest.jsonl`)

      const scroll = add(details, 'div')
      scroll.className = 'scroll'
      const table = add(scroll, 'table')
      table.className = 'files'
      const head = table.createTHead().insertRow()
      for (const text of ['File', 'Unpacked size', 'SHA-256']) add(head, 'th', text).scope = 'col'
      const body = table.createTBody()
      for (const { path, bytes, sha256 } of list) {
        const row = body.insertRow()
        link(row.insertCell(), path)
        row.insertCell().textContent = size(bytes)
        row.insertCell().textContent = sha256
      }
    }
    $('files').hidden = false
  }
  listFiles().catch((error) => console.error(error))

  let index
  try {
    // Whoever publishes a copy puts their own signature first.
    const manifest = await (await fetch('pools/manifest.jsonl', { cache: 'no-store' })).text()
    const [, publicKey] = /\ned25519 ([0-9a-f]{64}) /.exec(manifest) || []
    if (!publicKey) throw new Error('the manifest is not signed')
    index = TornadoIndex.openIndex({ mirrors: ['.'], publicKey, persist: false })
    const { toBlock, toBlockTime, stale, pools } = await index.status()

    $('address').textContent = `${new URL('.', location.href).href.replace(/\/$/, '')}#${publicKey}`
    $('block').textContent = number(toBlock)
    const hours = Math.max(0, Math.round((Date.now() / 1000 - toBlockTime) / 3600))
    $('time').textContent = `${utc(toBlockTime)} UTC (${hours} ${hours === 1 ? 'hour' : 'hours'} ago)`
    $('facts').hidden = false

    for (const { id, deposits, withdrawals, latest } of pools) {
      const [currency, amount] = id.split('-')
      const cells = [
        `${number(Number(amount))} ${currency === 'cdai' ? 'cDAI' : currency.toUpperCase()}`,
        number(deposits),
        number(withdrawals),
        latest.length ? utc(latest[0].time) : 'none'
      ]
      const row = $('rows').insertRow()
      for (const text of cells) row.insertCell().textContent = text
    }
    $('pools').hidden = false

    if (stale) state('Out of date: no new data has been published for a while.', 'bad')
    else state('Up to date', 'good')
  } catch (error) {
    console.error(error)
    state('The published data could not be read, is not signed, or its signature is not valid.', 'bad')
  } finally {
    if (index) index.close()
  }
})()
