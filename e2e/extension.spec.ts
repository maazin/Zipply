// Loads the built extension (npm run build first) in Chromium and runs it
// against saved copies of ATS forms served at their real hostnames.
import { test, expect, chromium, type BrowserContext, type Worker } from '@playwright/test'
import { readFileSync, writeFileSync, mkdtempSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'

const ROOT = join(import.meta.dirname, '..')
const DIST = join(ROOT, 'dist')
const FIX = join(ROOT, 'tests', 'fixtures')

let context: BrowserContext
let worker: Worker
let extId: string
const errors: string[] = []

test.beforeEach(async () => {
  errors.length = 0
  context = await chromium.launchPersistentContext('', {
    channel: 'chromium',
    headless: true,
    args: [`--disable-extensions-except=${DIST}`, `--load-extension=${DIST}`],
  })
  // Every site in this suite is a fixture. Never fall through to the network.
  await context.route(/^https?:/, route => route.abort('blockedbyclient'))
  await context.route('https://boards.greenhouse.io/**', (route) =>
    route.fulfill({ contentType: 'text/html', body: readFileSync(join(FIX, 'greenhouse.html'), 'utf8') }),
  )
  // Registered after the general Greenhouse route, so it wins for this path.
  await context.route('https://boards.greenhouse.io/globex/jobs/4012345/confirmation', (route) =>
    route.fulfill({ contentType: 'text/html', body: '<div id="application_confirmation"><h1>Thank you for applying to Globex!</h1></div>' }),
  )
  await context.route('https://careers.initech.com/**', (route) =>
    route.fulfill({ contentType: 'text/html', body: readFileSync(join(FIX, 'custom.html'), 'utf8') }),
  )
  await context.route('https://www.hooli.com/careers/apply', (route) =>
    route.fulfill({ contentType: 'text/html', body: readFileSync(join(FIX, 'custom.html'), 'utf8') }),
  )
  await context.route('https://www.hooli.com/careers/design/apply', (route) =>
    route.fulfill({ contentType: 'text/html', body: readFileSync(join(FIX, 'custom.html'), 'utf8').replace('Junior Data Engineer', 'Product Designer') }),
  )
  await context.route('https://www.hooli.com/thank-you', (route) =>
    route.fulfill({ contentType: 'text/html', body: '<h1>Thank you for applying!</h1><p>We will be in touch.</p>' }),
  )
  await context.route('https://www.linkedin.com/jobs/**', (route) =>
    route.fulfill({ contentType: 'text/html', body: readFileSync(join(FIX, 'linkedin.html'), 'utf8') }),
  )
  await context.route('https://shop.example.com/**', (route) =>
    route.fulfill({
      contentType: 'text/html',
      body: '<h1>Checkout</h1><form><label>Full name <input name=name></label><label>Email <input type=email></label><label>Address <input name=address></label><button>Pay now</button></form>',
    }),
  )
  await context.route('https://www.umbrella.org/**', (route) => {
    const form = readFileSync(join(FIX, 'custom.html'), 'utf8').match(/<form>[\s\S]*<\/form>/)![0]
    route.fulfill({
      contentType: 'text/html',
      body: `<h1>Open roles</h1><button id="apply">Apply now</button><div id="slot"></div>
        <script>document.getElementById('apply').onclick = () => { document.getElementById('slot').innerHTML = ${JSON.stringify(form)} }</script>`,
    })
  })
  await context.route('https://jobs.lever.co/**', (route) =>
    route.fulfill({ contentType: 'text/html', body: readFileSync(join(FIX, 'lever.html'), 'utf8') }),
  )
  worker = context.serviceWorkers()[0] ?? (await context.waitForEvent('serviceworker'))
  extId = new URL(worker.url()).host
  await seedProfile()
  context.on('page', (p) => p.on('console', (m) => m.type() === 'error' && errors.push(`${p.url()}: ${m.text()}`)))
})

test.afterEach(async () => {
  await context?.close()
  expect(errors.filter(e => !/favicon|ERR_FILE_NOT_FOUND/.test(e))).toEqual([])
})

// Every test starts with a profile, including a filtered run or a restart.
async function seedProfile() {
  // Installation opens Profile itself. Reuse it instead of racing that navigation.
  const optionsUrl = `chrome-extension://${extId}/src/options/index.html`
  await expect.poll(() => context.pages().some(p => p.url() === optionsUrl)).toBe(true)
  const page = context.pages().find(p => p.url() === optionsUrl)!
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()))
  await expect(page.getByRole('heading', { name: 'Your profile' })).toBeVisible()
  await expect(page.getByText('Drop your resume here')).toBeVisible()

  const file = join(mkdtempSync(join(tmpdir(), 'zp-')), 'profile.json')
  writeFileSync(
    file,
    JSON.stringify({
      format: 'zipply-profile',
      version: 1,
      exportedAt: new Date().toISOString(),
      profile: {
        basics: { firstName: 'Ada', lastName: 'Lovelace', email: 'ada@example.com', phone: '(813) 555-0100', city: 'Tampa', state: 'FL', country: 'United States' },
        links: { linkedin: 'https://linkedin.com/in/ada', github: 'https://github.com/ada', portfolio: '', other: '' },
        work: [{ id: 'w1', title: 'Data Analyst Intern', company: 'Acme Corp', location: 'Tampa, FL', start: '2025-05', end: '2025-08', current: false, description: 'SQL, Tableau' }],
        education: [],
        skills: ['Python', 'SQL'],
        answers: { authorizationCountry: 'US', workAuthorized: 'Yes', needsSponsorship: 'No' },
      },
      resumes: [],
    }),
  )
  await page.locator('#privacy input[type=file]').setInputFiles(file)
  await expect(page.getByText('Imported.')).toBeVisible()
  await page.reload()
  await expect(page.locator('#basics input').first()).toHaveValue('Ada')
  await page.locator('#resumes input[type=file]').setInputFiles(join(FIX, 'resume.pdf'))
  await expect(page.locator('#resumes').getByText('resume.pdf')).toBeVisible({ timeout: 15_000 })
  await page.close()
}

test('Profile page reopens with the imported profile', async () => {
  const page = await context.newPage()
  await page.goto(`chrome-extension://${extId}/src/options/index.html`)
  await expect(page.locator('#basics input').first()).toHaveValue('Ada')
  await expect(page.getByText('3 of 3 complete')).toBeVisible()
  await page.getByText('Profile checklist', { exact: false }).click()
  await page.getByRole('link', { name: /Work eligibility/ }).click()
  await expect(page.locator('nav [aria-current]')).toHaveText('Standard answers')
  await page.setViewportSize({ width: 375, height: 720 })
  await page.getByLabel('Jump to section').selectOption('quality')
  await expect(page.locator('#quality')).toBeInViewport()
  await page.close()
})

test('Adds a PDF resume and grades it', async () => {
  const page = await context.newPage()
  page.on('pageerror', (e) => errors.push(e.message))
  await page.goto(`chrome-extension://${extId}/src/options/index.html`)
  await expect(page.locator('#resumes').getByText('resume.pdf')).toBeVisible({ timeout: 15_000 })
  await expect(page.locator('#resumes').getByText(/ATS read: (Good|Fix)/)).toBeVisible()
  await expect(page.locator('#resumes').getByText(/detached/i)).toHaveCount(0)
  await page.close()
})

test('Fills a Greenhouse form on its real hostname', async () => {
  const page = await context.newPage()
  await page.goto('https://boards.greenhouse.io/globex/jobs/4012345')
  // Content script registers the frame with the worker.
  await expect
    .poll(async () => worker.evaluate(async () => Object.keys(await chrome.storage.session.get(null)).filter((k) => k.startsWith('frames:')).length), { timeout: 10_000 })
    .toBeGreaterThan(0)

  const reports = await worker.evaluate(async () => {
    const [tab] = await chrome.tabs.query({ url: 'https://boards.greenhouse.io/*' })
    return (await chrome.tabs.sendMessage(tab.id!, { type: 'fill', resumeId: null }, { frameId: 0 })) as { reports: { status: string }[] }
  })
  expect(reports.reports.length).toBeGreaterThan(8)
  await expect(page.locator('#first_name')).toHaveValue('Ada')
  await expect(page.locator('#last_name')).toHaveValue('Lovelace')
  await expect(page.locator('#email')).toHaveValue('ada@example.com')
  await expect(page.locator('#q4')).toHaveValue('0') // sponsorship: No
  await expect(page.locator('#gender option:checked')).toHaveText('Decline To Self Identify')
  await expect(page.locator('#q6')).not.toBeChecked()

  // The toolbar dot is on for this tab.
  const badge = await worker.evaluate(async () => {
    const [tab] = await chrome.tabs.query({ url: 'https://boards.greenhouse.io/*' })
    return chrome.action.getBadgeText({ tabId: tab.id })
  })
  expect(badge).toBe(' ')

  // Leave the filled form without submitting: the panel lists it to log or dismiss.
  const tabId = await worker.evaluate(async () => (await chrome.tabs.query({ url: 'https://boards.greenhouse.io/*' }))[0].id)
  await page.goto('https://jobs.lever.co/globex/1b2c3d4e/apply')
  const panel = await context.newPage()
  await panel.goto(`chrome-extension://${extId}/src/sidepanel/index.html?tabId=${tabId}`)
  // One summary line; open it to see the job.
  await expect(panel.getByTestId('since-last-time')).toContainText('1 to log', { timeout: 10_000 })
  await panel.getByRole('button', { name: /Since last time/ }).click()
  await expect(panel.getByText('Filled but not logged')).toBeVisible()
  await expect(panel.getByText('Data Analyst I')).toBeVisible()
  await panel.close()
  await page.close()
})

test('Logs a submitted application and shows it waiting for the sheet', async () => {
  const page = await context.newPage()
  await page.goto('https://boards.greenhouse.io/globex/jobs/4012345')
  await expect
    .poll(async () => worker.evaluate(async () => Object.keys(await chrome.storage.session.get(null)).some((k) => k.startsWith('job:'))), { timeout: 10_000 })
    .toBe(true)
  await worker.evaluate(async () => {
    const [tab] = await chrome.tabs.query({ url: 'https://boards.greenhouse.io/*' })
    await chrome.tabs.sendMessage(tab.id!, { type: 'fill', resumeId: null }, { frameId: 0 })
  })
  await expect(page.locator('#first_name')).toHaveValue('Ada')

  // Submitting reaches the confirmation page: the job is logged. Google isn't
  // connected here, so it waits in the queue, and the Profile page says so.
  const opts = await context.newPage()
  await opts.goto(`chrome-extension://${extId}/src/options/index.html#connections`)
  await expect(opts.locator('#connections')).toBeVisible()
  await page.goto('https://boards.greenhouse.io/globex/jobs/4012345/confirmation')
  await expect(opts.getByText('1 change saved locally')).toBeVisible({ timeout: 15_000 })
  await expect(opts.locator('#connections')).toContainText('Globex: Data Analyst I')
  await opts.goto(`chrome-extension://${extId}/src/options/index.html#applications`)
  await opts.getByRole('button', { name: /Data Analyst.*Globex/ }).click()
  await expect(opts.getByText('Last attached by Zipply · resume.pdf')).toBeVisible()
  await expect(opts.getByLabel('Confirmed resume used')).toHaveValue('')
  await expect(opts.getByText('Results by resume')).toHaveCount(0)
  await opts.getByRole('button', { name: 'Use this filename' }).click()
  await expect(opts.getByLabel('Confirmed resume used')).toHaveValue('resume.pdf')
  await opts.getByRole('button', { name: 'Save changes' }).click()
  await expect(opts.getByText('Results by resume')).toBeVisible()
  await opts.close()
  await page.close()
})

test('Detects and fills an application on a site with no adapter', async () => {
  const badgeFor = (pattern: string) =>
    worker.evaluate(async (p) => {
      const [tab] = await chrome.tabs.query({ url: p })
      return chrome.action.getBadgeText({ tabId: tab.id })
    }, pattern)

  const shop = await context.newPage()
  await shop.goto('https://shop.example.com/checkout')
  const job = await context.newPage()
  await job.goto('https://careers.initech.com/jobs/42')
  await expect.poll(() => badgeFor('https://careers.initech.com/*'), { timeout: 10_000 }).toBe(' ')
  expect(await badgeFor('https://shop.example.com/*')).toBe('')

  await worker.evaluate(async () => {
    const [tab] = await chrome.tabs.query({ url: 'https://careers.initech.com/*' })
    await chrome.tabs.sendMessage(tab.id!, { type: 'fill', resumeId: null }, { frameId: 0 })
  })
  await expect(job.locator('input[name="applicant_given"]')).toHaveValue('Ada')
  await expect(job.locator('input[name="contact"]')).toHaveValue('ada@example.com')
  await shop.close()
  await job.close()

  // A form that only appears after clicking "Apply" is picked up too.
  const late = await context.newPage()
  await late.goto('https://www.umbrella.org/careers')
  await late.waitForTimeout(1500)
  expect(await badgeFor('https://www.umbrella.org/*')).toBe('')
  await late.click('#apply')
  await expect.poll(() => badgeFor('https://www.umbrella.org/*'), { timeout: 10_000 }).toBe(' ')
  await late.close()
})

test('The Zipply tab sits on job pages, opens the panel, and hides per site', async () => {
  const shop = await context.newPage()
  await shop.goto('https://shop.example.com/checkout')
  const job = await context.newPage()
  await job.goto('https://careers.initech.com/jobs/42')
  const tab = job.locator('zipply-tab .tab')
  await expect(tab).toBeVisible({ timeout: 10_000 })
  // The green dot: there's a form to fill.
  await expect(tab).toHaveClass(/form/)
  await shop.waitForTimeout(1500)
  await expect(shop.locator('zipply-tab')).toHaveCount(0)
  await shop.close()

  // A click opens the side panel for this tab (Chrome accepts it: the click counts as your action).
  await worker.evaluate(() => {
    const g = globalThis as { panelOpens?: string[] }
    g.panelOpens = []
    const open = chrome.sidePanel.open.bind(chrome.sidePanel)
    chrome.sidePanel.open = (o) =>
      open(o).then(
        () => void g.panelOpens!.push('opened'),
        (e: Error) => void g.panelOpens!.push(e.message),
      )
  })
  await tab.click()
  await expect.poll(() => worker.evaluate(() => (globalThis as { panelOpens?: string[] }).panelOpens)).toEqual(['opened'])
  await expect(job.locator('zipply-tab .note')).toHaveCount(0)
  // Close it again: an open panel follows every tab and would change what later tests see.
  await worker.evaluate(async () => {
    await chrome.sidePanel.setOptions({ enabled: false })
    await chrome.sidePanel.setOptions({ enabled: true })
  })

  // Dragged, it moves and stays where you left it.
  const box = (await tab.boundingBox())!
  await job.mouse.move(box.x + 20, box.y + 20)
  await job.mouse.down()
  await job.mouse.move(box.x + 20, box.y + 140, { steps: 6 })
  await job.mouse.up()
  expect((await tab.boundingBox())!.y).toBeGreaterThan(box.y + 100)
  await expect.poll(() => worker.evaluate(async () => (await chrome.storage.local.get('sideTabTop')).sideTabTop)).toBeGreaterThan(0)

  await job.locator('zipply-tab').hover()
  await job.locator('zipply-tab .close').click()
  await expect(job.locator('zipply-tab .tab')).toHaveCount(0)
  await job.reload()
  await job.waitForTimeout(2500)
  await expect(job.locator('zipply-tab')).toHaveCount(0)
  expect(await worker.evaluate(async () => (await chrome.storage.local.get('sideTabHidden')).sideTabHidden)).toEqual(['careers.initech.com'])
  await worker.evaluate(() => chrome.storage.local.remove(['sideTabHidden', 'sideTabTop']))
  await job.close()
})

test('A job you applied to says so beside the Zipply tab, with the date', async () => {
  // An application found in email: company and date, no role or job ID.
  const row = { key: 'row|e2e1', appId: 'e2e1', company: 'Initech', companyNorm: 'initech', title: '', jobId: '', url: '', dateApplied: '2026-10-22', status: 'Rejected', firstReply: '', lastStatusChange: '2026-10-24' }
  const store = (op: 'put' | 'delete') =>
    worker.evaluate(
      ([op, row]) =>
        new Promise<void>((res) => {
          const r = indexedDB.open('zipply')
          r.onsuccess = () => {
            const s = r.result.transaction('applied', 'readwrite').objectStore('applied')
            const q = op === 'put' ? s.put(row) : s.delete(row.key)
            q.onsuccess = () => res()
          }
        }),
      [op, row] as const,
    )
  await store('put')
  const job = await context.newPage()
  await job.goto('https://careers.initech.com/jobs/42')
  const line = job.locator('zipply-tab .applied')
  await expect(line).toBeVisible({ timeout: 10_000 })
  await expect(line).toHaveText('You applied to Initech on Oct 22, 2026 · Rejected (role not saved)')
  await job.close()
  await store('delete')
  // With no application, nothing is said.
  const again = await context.newPage()
  await again.goto('https://careers.initech.com/jobs/43')
  await expect(again.locator('zipply-tab .tab')).toBeVisible({ timeout: 10_000 })
  await again.waitForTimeout(1500)
  await expect(again.locator('zipply-tab .applied')).toBeHidden()
  await again.close()
})

test('Logs a submit that redirects to a different thank-you address', async () => {
  const unlogged = () =>
    worker.evaluate(
      () =>
        new Promise<number>((res) => {
          const r = indexedDB.open('zipply')
          r.onsuccess = () => {
            const q = r.result.transaction('unlogged').objectStore('unlogged').count()
            q.onsuccess = () => res(q.result)
          }
        }),
    )
  const page = await context.newPage()

  // Typing in a field yourself is not a Zipply fill: leaving doesn't flag it.
  await page.goto('https://www.hooli.com/careers/apply')
  await page.waitForTimeout(1500)
  const before = await unlogged()
  await page.fill('input[name="pc"]', '10001')
  await page.locator('input[name="pc"]').blur()
  await page.waitForTimeout(800)
  await page.goto('https://shop.example.com/checkout')
  await page.waitForTimeout(800)
  expect(await unlogged()).toBe(before)

  // Fill, submit, land on /thank-you: the job is logged (queued, Google isn't connected here).
  await page.goto('https://www.hooli.com/careers/apply')
  await expect
    .poll(
      async () =>
        worker.evaluate(async () => {
          const [tab] = await chrome.tabs.query({ url: 'https://www.hooli.com/*' })
          return Boolean(tab && (await chrome.storage.session.get(`frames:${tab.id}`))[`frames:${tab.id}`])
        }),
      { timeout: 10_000 },
    )
    .toBe(true)
  await worker.evaluate(async () => {
    const [tab] = await chrome.tabs.query({ url: 'https://www.hooli.com/*' })
    await chrome.tabs.sendMessage(tab.id!, { type: 'fill', resumeId: null }, { frameId: 0 })
  })
  await expect(page.locator('input[name="applicant_given"]')).toHaveValue('Ada')
  await page.goto('https://www.hooli.com/thank-you')
  const opts = await context.newPage()
  await opts.goto(`chrome-extension://${extId}/src/options/index.html#connections`)
  await expect(opts.locator('#connections')).toContainText('Initech: Junior Data Engineer', { timeout: 15_000 })
  await opts.close()
  await page.close()
})

test('Logs the next job you apply to in the same tab, even after Pause', async () => {
  const page = await context.newPage()
  const hooliTab = () => worker.evaluate(async () => (await chrome.tabs.query({ url: 'https://www.hooli.com/*' }))[0].id!)
  const ready = () =>
    expect
      .poll(async () => worker.evaluate(async (id) => Boolean((await chrome.storage.session.get(`frames:${id}`))[`frames:${id}`]), await hooliTab()), { timeout: 10_000 })
      .toBe(true)
  const fill = async () => worker.evaluate(async (id) => chrome.tabs.sendMessage(id, { type: 'fill', resumeId: null }, { frameId: 0 }), await hooliTab())
  const logged = async (who: string) => {
    const opts = await context.newPage()
    await opts.goto(`chrome-extension://${extId}/src/options/index.html#connections`)
    await expect(opts.locator('#connections')).toContainText(who, { timeout: 15_000 })
    await opts.close()
  }

  // One application, submitted and logged.
  await page.goto('https://www.hooli.com/careers/apply')
  await ready()
  await fill()
  await expect(page.locator('input[name="applicant_given"]')).toHaveValue('Ada')
  await page.goto('https://www.hooli.com/thank-you')
  await logged('Initech: Junior Data Engineer')

  // The next one on the same site, in the same tab, paused partway: it's its own row.
  await page.goto('https://www.hooli.com/careers/design/apply')
  await ready()
  await fill()
  await expect(page.locator('input[name="applicant_given"]')).toHaveValue('Ada')
  await worker.evaluate(async (id) => chrome.tabs.sendMessage(id, { type: 'stop' }, { frameId: 0 }), await hooliTab())
  await page.goto('https://www.hooli.com/thank-you')
  await logged('Initech: Product Designer')
  await page.close()
})

test('Scans a Lever posting and the side panel renders', async () => {
  const page = await context.newPage()
  await page.goto('https://jobs.lever.co/globex/1b2c3d4e/apply')
  await page.waitForTimeout(1500)
  const scan = await worker.evaluate(async () => {
    const [tab] = await chrome.tabs.query({ url: 'https://jobs.lever.co/*' })
    return chrome.tabs.sendMessage(tab.id!, { type: 'scan' }, { frameId: 0 })
  })
  expect(scan).toMatchObject({ ats: 'Lever', posting: { title: 'Data Analyst', company: 'Globex', jobId: '1b2c3d4e' } })

  const panel = await context.newPage()
  await panel.goto(`chrome-extension://${extId}/src/sidepanel/index.html`)
  await expect(panel.getByText('Zipply', { exact: true })).toBeVisible()
  await panel.close()
  await page.close()
})

test('The panel shows the keywords you match, and Pause stops filling the next steps', async () => {
  const page = await context.newPage()
  const panel = await context.newPage()
  try {
    await page.goto('https://www.linkedin.com/jobs/search/?currentJobId=111')
    const tabId = await worker.evaluate(async () => (await chrome.tabs.query({ url: 'https://www.linkedin.com/*' }))[0].id!)
    await panel.goto(`chrome-extension://${extId}/src/sidepanel/index.html?tabId=${tabId}`)
    await expect(panel.getByTestId('matched-keywords')).toContainText('Top matches', { timeout: 15_000 })
    await expect(panel.getByTestId('matched-keywords')).toContainText('SQL')

    // No form here yet: Zipply waits to fill the application when Apply opens it. Pause cancels that.
    await panel.getByRole('button', { name: 'Fill the application when it opens' }).click()
    await expect(panel.getByRole('button', { name: 'Pause' })).toBeVisible()
    expect(await worker.evaluate((id) => chrome.storage.session.get(`auto:${id}`), tabId)).not.toEqual({})
    await panel.getByRole('button', { name: 'Pause' }).click()
    await expect(panel.getByTestId('paused')).toBeVisible()
    await expect(panel.getByRole('button', { name: 'Pause' })).toHaveCount(0)
    expect(await worker.evaluate((id) => chrome.storage.session.get(`auto:${id}`), tabId)).toEqual({})
  } finally {
    await panel.close()
    await page.close()
  }
})

test('"Ask AI" sits by questions the fill left, and asks the AI for that one', async () => {
  const page = await context.newPage()
  const panel = await context.newPage()
  try {
    await page.goto('https://careers.initech.com/jobs/42')
    const tabId = await worker.evaluate(async () => (await chrome.tabs.query({ url: 'https://careers.initech.com/*' }))[0].id!)
    await panel.goto(`chrome-extension://${extId}/src/sidepanel/index.html?tabId=${tabId}`)
    await panel.getByRole('button', { name: 'Fill this page' }).click()
    const ask = panel.getByRole('listitem').filter({ hasText: 'Tell us about a project' }).getByRole('button', { name: 'Ask AI' })
    await expect(ask).toBeVisible({ timeout: 15_000 })
    // The salary question is yours to answer: no button.
    await expect(panel.getByRole('listitem').filter({ hasText: 'Desired salary' }).getByRole('button', { name: 'Ask AI' })).toHaveCount(0)
    // No Gemini key in this test profile, so the AI says why it can't.
    await ask.click()
    await expect(panel.getByRole('listitem').filter({ hasText: 'Tell us about a project' })).toContainText(/AI|model|key/i, { timeout: 15_000 })
  } finally {
    await panel.close()
    await page.close()
  }
})

test('Shows a match score on a LinkedIn job and its card', async () => {
  const page = await context.newPage()
  await page.goto('https://www.linkedin.com/jobs/search/?currentJobId=111')
  const detail = page.locator('.jobs-search__job-details--container [data-zipply-pill="111"]')
  await expect(detail).toHaveText(/^\d+ · (Apply|Maybe|Skip)( · ✓ [^·]+)?$/, { timeout: 10_000 })
  await expect(page.locator('li[data-occludable-job-id="111"] [data-zipply-pill="111"]')).toHaveText(/^\d+ · /)
  await expect(page.locator('[data-zipply-pill="222"]')).toHaveCount(0)
  // Inside the h1, on the title's line.
  await expect(page.locator('.job-details-jobs-unified-top-card__job-title h1 > [data-zipply-pill="111"]')).toHaveCount(1)
  // Clipped and subsequently expanded descriptions share a job ID.
  const original = await page.locator('#job-details').innerHTML()
  await page.locator('#job-details').evaluate(el => { el.textContent = 'We want someone to help our team.' })
  await expect(detail).toHaveText('Need more job details')
  await expect(page.locator('li[data-occludable-job-id="111"] [data-zipply-pill="111"]')).toHaveText('Need more job details')
  await page.locator('#job-details').evaluate((el, html) => { el.innerHTML = html }, original)
  await expect(detail).toHaveText(/^\d+ · /)
  // Open job 222 the way LinkedIn does: same page, same title element, new text.
  await page.evaluate(() => {
    history.pushState(null, '', '/jobs/search/?currentJobId=222')
    document.querySelector('.job-details-jobs-unified-top-card__job-title h1 a')!.textContent = 'Senior Staff Engineer'
    document.querySelector('#job-details')!.insertAdjacentHTML('afterbegin', '<p>Staff engineer owning distributed systems in Go and Kubernetes.</p>')
  })
  await expect(page.locator('.jobs-search__job-details--container [data-zipply-pill="222"]')).toHaveText(/^\d+ · /, { timeout: 10_000 })
  await expect(page.locator('.jobs-search__job-details--container [data-zipply-pill]')).toHaveCount(1)
  await page.close()
})

test("Doesn't store what you type: the next fill uses your profile again", async () => {
  const page = await context.newPage()
  const fill = () =>
    worker.evaluate(async () => {
      const [tab] = await chrome.tabs.query({ url: 'https://boards.greenhouse.io/*' })
      await chrome.tabs.sendMessage(tab.id!, { type: 'fill', resumeId: null }, { frameId: 0 })
    })
  await page.goto('https://boards.greenhouse.io/globex/jobs/4012345')
  await page.waitForTimeout(1500)
  await fill()
  await expect(page.locator('#phone')).toHaveValue('(813) 555-0100')
  await page.fill('#phone', '+1 813 555 0199')
  await page.locator('#phone').blur()
  await page.waitForTimeout(800)

  await page.reload()
  await page.waitForTimeout(1500)
  await fill()
  await expect(page.locator('#phone')).toHaveValue('(813) 555-0100')
  await page.close()
})

test('Profile page shows Status and copies diagnostics', async () => {
  const page = await context.newPage()
  await page.goto(`chrome-extension://${extId}/src/options/index.html#status`)
  const status = page.locator('#status')
  await expect(status.getByText('Google', { exact: true })).toBeVisible({ timeout: 15_000 })
  await expect(status.getByText('Queue', { exact: true })).toBeVisible()
  await expect(status).toContainText(/Not signed in/)
  // Playwright can't grant clipboard access to extension pages; capture the write instead.
  await page.evaluate(() => {
    navigator.clipboard.writeText = async (t: string) => void ((window as unknown as { __clip: string }).__clip = t)
  })
  await status.getByRole('button', { name: 'Copy diagnostics' }).click()
  await expect(status).toContainText('Copied.')
  const clip = await page.evaluate(() => (window as unknown as { __clip: string }).__clip)
  const d = JSON.parse(clip)
  expect(d.zipply).toBeTruthy()
  expect(clip).not.toMatch(/ada@example\.com|Globex|Lovelace/)
  await page.close()
})

test('Saves a form for testing, with nothing personal in it', async () => {
  const page = await context.newPage()
  await page.goto('https://boards.greenhouse.io/globex/jobs/4012345')
  await page.waitForTimeout(1500)
  const tabId = await worker.evaluate(async () => (await chrome.tabs.query({ url: 'https://boards.greenhouse.io/*' }))[0].id)
  await page.fill('#first_name', 'Ada')
  await page.fill('#email', 'ada@example.com')
  const panel = await context.newPage()
  await panel.goto(`chrome-extension://${extId}/src/sidepanel/index.html?tabId=${tabId}`)
  await expect(panel.getByRole('button', { name: 'Save form' })).toBeVisible({ timeout: 15_000 })
  const [download] = await Promise.all([panel.waitForEvent('download'), panel.getByRole('button', { name: 'Save form' }).click()])
  expect(download.suggestedFilename()).toMatch(/^zipply-form-boards\.greenhouse\.io-\d{4}-\d{2}-\d{2}\.html$/)
  const html = readFileSync(await download.path(), 'utf8')
  expect(html).toContain('id="first_name"')
  expect(html).not.toMatch(/ada@example\.com|Lovelace|value="Ada"/)
  await panel.close()
  await page.close()
})

test('Ranks all your resumes for a job and suggests the best', async () => {
  // A second resume: frontend, next to the data analyst PDF.
  const opts = await context.newPage()
  opts.on('pageerror', (e) => errors.push(e.message))
  await opts.goto(`chrome-extension://${extId}/src/options/index.html`)
  await opts.locator('#resumes input[type=file]').setInputFiles(join(FIX, 'resume-frontend.docx'))
  await expect(opts.locator('#resumes').getByText('resume-frontend.docx')).toBeVisible({ timeout: 15_000 })
  await expect(opts.locator('#resumes').getByText('Keep up to 10 versions', { exact: false })).toBeVisible()
  await opts.locator('#resumes input[placeholder="Tag"]').nth(1).fill('Frontend')

  // Paste a description on the Resumes page.
  const box = opts.locator('#resumes textarea')
  await box.fill('Frontend Engineer. Requirements: React, TypeScript, CSS and Node. Nice to have: Figma. You will build interfaces for millions of people.')
  await opts.getByRole('button', { name: 'Compare resumes' }).click()
  const ranking = opts.getByTestId('resume-ranking')
  await expect(ranking.locator('li')).toHaveCount(2)
  await expect(ranking.locator('li').first()).toContainText('Frontend')
  await expect(ranking.locator('li').first()).toContainText(/Best/)
  await expect(ranking).toContainText(/^.*Frontend scores \d+ points above resume\.pdf: it covers /)
  await box.fill('Data Analyst. Requirements: SQL, Python, Tableau and Excel. Nice to have: Pandas. You will build dashboards for operations teams.')
  await opts.getByRole('button', { name: 'Compare resumes' }).click()
  await expect(ranking.locator('li').first()).toContainText('resume.pdf')
  await opts.close()

  // The side panel on a Data Analyst posting: both resumes, PDF first, and you can switch.
  const page = await context.newPage()
  await page.goto('https://boards.greenhouse.io/globex/jobs/4012345')
  await page.waitForTimeout(1000)
  const tabId = await worker.evaluate(async () => (await chrome.tabs.query({ url: 'https://boards.greenhouse.io/*' }))[0].id)
  const panel = await context.newPage()
  await panel.goto(`chrome-extension://${extId}/src/sidepanel/index.html?tabId=${tabId}`)
  const rows = panel.getByTestId('resume-ranking').locator('li button')
  await expect(rows).toHaveCount(2, { timeout: 15_000 })
  await expect(rows.first()).toContainText('resume.pdf')
  const explanation = panel.locator('details').filter({ has: panel.locator('summary', { hasText: 'How this resume scored' }) })
  await explanation.locator('summary').click()
  await expect(explanation).toContainText('Skills used in examples · 25% weight')
  await expect(explanation).toContainText('Required')
  await expect(explanation).toContainText('SQL')
  await expect(rows.first()).toHaveAttribute('aria-pressed', 'true')
  await expect(rows.nth(1)).toContainText(/missing .*(SQL|Python|Tableau)/)
  await rows.nth(1).click()
  await expect(rows.nth(1)).toHaveAttribute('aria-pressed', 'true')
  await panel.close()
  await page.close()

  // LinkedIn pills name the best resume and list the others on hover.
  const li = await context.newPage()
  await li.goto('https://www.linkedin.com/jobs/search/?currentJobId=111')
  const pillEl = li.locator('.jobs-search__job-details--container [data-zipply-pill="111"]')
  await expect(pillEl).toHaveText(/^\d+ · (Apply|Maybe|Skip) · resume\.pdf( · ✓ [^·]+)?$/, { timeout: 10_000 })
  await expect(pillEl.locator('span')).toHaveAttribute('title', /Best resume: resume\.pdf \(\d+\)\nOthers: Frontend \d+/)
  await li.close()
})

test('Holds 10 resumes, ranks all 10, and refuses an 11th', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'zipply-resumes-'))
  const opts = await context.newPage()
  opts.on('pageerror', (e) => errors.push(e.message))
  await opts.goto(`chrome-extension://${extId}/src/options/index.html`)
  const section = opts.locator('#resumes')
  await expect(section.getByText('resume.pdf')).toBeVisible()
  await section.locator('input[type=file]').first().setInputFiles(join(FIX, 'resume-frontend.docx'))
  await expect(section.getByText('resume-frontend.docx')).toBeVisible({ timeout: 15_000 })
  const have = await section.locator('input[placeholder="Tag"]').count()
  expect(have).toBe(2)
  for (let i = have + 1; i <= 10; i++) {
    const f = join(dir, `resume-${i}.docx`)
    writeFileSync(f, readFileSync(join(FIX, 'resume-frontend.docx')))
    await section.locator('input[type=file]').first().setInputFiles(f)
    await expect(section.getByText(`resume-${i}.docx`)).toBeVisible({ timeout: 15_000 })
  }
  await expect(section.locator('input[placeholder="Tag"]')).toHaveCount(10)
  // Full: the add button goes away.
  await expect(section.getByText('Add a resume')).toHaveCount(0)

  await section.locator('textarea').fill('Data Analyst. Requirements: SQL, Python, Tableau and Excel. Nice to have: Pandas. You will build dashboards for operations teams.')
  await opts.getByRole('button', { name: 'Compare resumes' }).click()
  // The top 3 first; the rest on request.
  await expect(opts.getByTestId('resume-ranking').locator('li')).toHaveCount(3)
  await opts.getByRole('button', { name: 'Show all 10' }).click()
  await expect(opts.getByTestId('resume-ranking').locator('li')).toHaveCount(10)
  await expect(opts.getByTestId('resume-ranking').locator('li').first()).toContainText('resume.pdf')

  await opts.close()
})

const jobOf = (pattern: string) =>
  worker.evaluate(async (p) => {
    const tabs = await chrome.tabs.query({ url: p })
    if (!tabs.length) return null
    const key = `job:${tabs[tabs.length - 1].id}`
    return ((await chrome.storage.session.get(key))[key] as { posting: { title: string; company: string; description: string; url: string } } | undefined) ?? null
  }, pattern)

async function routeHandoff() {
  const form = readFileSync(join(FIX, 'custom.html'), 'utf8')
  const ld = JSON.stringify({ '@context': 'https://schema.org', '@type': 'JobPosting', title: 'Analytics Engineer', hiringOrganization: { '@type': 'Organization', name: 'Hooli' }, description: '<p>Requirements:</p><ul><li>SQL and dbt</li><li>Python</li></ul>' + '<p>You will own the warehouse models that every team reads from.</p>'.repeat(4) })
  await context.route('https://jobs.hooli.xyz/**', (route) =>
    route.fulfill({ contentType: 'text/html', body: `<title>Analytics Engineer | Hooli</title><script type="application/ld+json">${ld}</script><h1>Analytics Engineer</h1><p>About the role.</p><a id="apply" href="https://apply.hooli-talent.net/form">Apply</a><a id="apply-new" target="_blank" href="https://apply.hooli-talent.net/form2">Apply in new tab</a>` }),
  )
  await context.route('https://apply.hooli-talent.net/**', (route) => route.fulfill({ contentType: 'text/html', body: form }))

}

test('Keeps the job from a posting page through "Apply" to the form on another site', async () => {
  await routeHandoff()
  // Same tab: the posting page is remembered, then "Apply" goes to another site.
  const page = await context.newPage()
  await page.goto('https://jobs.hooli.xyz/analytics-engineer')
  await expect.poll(async () => (await jobOf('https://jobs.hooli.xyz/*'))?.posting.title, { timeout: 10_000 }).toBe('Analytics Engineer')
  await page.click('#apply')
  await page.waitForURL('https://apply.hooli-talent.net/form')
  await page.waitForTimeout(2000)
  const kept = await jobOf('https://apply.hooli-talent.net/*')
  // The form page's own heading ("Junior Data Engineer") doesn't replace the job.
  expect(kept?.posting).toMatchObject({ title: 'Analytics Engineer', company: 'Hooli' })
  expect(kept?.posting.description).toContain('warehouse models')

  // New tab: "Apply" that opens a tab carries the job over.
  await page.goto('https://jobs.hooli.xyz/analytics-engineer')
  await page.waitForTimeout(1000)
  const [popup] = await Promise.all([context.waitForEvent('page'), page.click('#apply-new')])
  await popup.waitForURL('https://apply.hooli-talent.net/form2')
  await popup.waitForTimeout(1500)
  expect((await jobOf('https://apply.hooli-talent.net/form2'))?.posting).toMatchObject({ title: 'Analytics Engineer', company: 'Hooli' })
  await popup.close()
  await page.close()
})

test('Keeps the LinkedIn job when Apply goes to the company form', async () => {
  const page = await context.newPage()
  await page.goto('https://www.linkedin.com/jobs/search/?currentJobId=111')
  await expect.poll(async () => (await jobOf('https://www.linkedin.com/*'))?.posting.company, { timeout: 10_000 }).toBe('Globex')
  await page.goto('https://careers.initech.com/jobs/42')
  await page.waitForTimeout(2000)
  const kept = await jobOf('https://careers.initech.com/*')
  expect(kept?.posting).toMatchObject({ title: 'Data Analyst', company: 'Globex' })
  expect(kept?.posting.description).toContain('SQL and Python')
  await page.close()
})

test('An active fill cannot follow a tab to another employer or a checkout', async () => {
  const page = await context.newPage()
  await page.goto('https://www.hooli.com/careers/apply')
  await page.waitForTimeout(1200)
  await worker.evaluate(async () => {
    const [tab] = await chrome.tabs.query({ url: 'https://www.hooli.com/*' })
    await chrome.tabs.sendMessage(tab.id!, { type: 'fill', resumeId: null }, { frameId: 0 })
  })
  await expect(page.locator('input[name="applicant_given"]')).toHaveValue('Ada')
  const popup = await Promise.all([context.waitForEvent('page'), page.evaluate(() => { window.open('https://careers.initech.com/jobs/43') })]).then(([p]) => p)
  await popup.waitForLoadState()
  await page.goto('https://shop.example.com/checkout')
  await page.waitForTimeout(2500)
  await expect(page.locator('input[name="name"]')).toHaveValue('')
  await expect(page.locator('input[type=email]')).toHaveValue('')
  await expect(popup.locator('input[name="contact"]')).toHaveValue('')
  await popup.close()
  // A genuine job form still needs fresh consent if the application changed.
  await page.goto('https://www.hooli.com/careers/apply')
  await page.waitForTimeout(1200)
  await worker.evaluate(async () => {
    const [tab] = await chrome.tabs.query({ url: 'https://www.hooli.com/*' })
    await chrome.tabs.sendMessage(tab.id!, { type: 'fill', resumeId: null }, { frameId: 0 })
  })
  await page.goto('https://careers.initech.com/jobs/43')
  await page.waitForTimeout(2500)
  await expect(page.locator('input[name="applicant_given"]')).toHaveValue('')
  await expect(page.locator('input[name="contact"]')).toHaveValue('')
  // A tab you open separately (not from the filled one) stays untouched.
  const [other] = await Promise.all([
    context.waitForEvent('page'),
    worker.evaluate(() => chrome.tabs.create({ url: 'https://careers.initech.com/jobs/44' })),
  ])
  await other.waitForLoadState()
  await other.waitForTimeout(2500)
  await expect(other.locator('input[name="applicant_given"]')).toHaveValue('')
  await other.close()
  await page.close()
})

test('"Fill the application when it opens" on a posting page fills the form after Apply', async () => {
  await routeHandoff()
  const page = await context.newPage()
  await page.goto('https://jobs.hooli.xyz/analytics-engineer')
  const tabId = await worker.evaluate(async () => (await chrome.tabs.query({ url: 'https://jobs.hooli.xyz/*' }))[0].id!)
  const panel = await context.newPage()
  await panel.goto(`chrome-extension://${extId}/src/sidepanel/index.html?tabId=${tabId}`)
  await panel.getByRole('button', { name: 'Fill the application when it opens' }).click()
  await expect(panel.getByRole('button', { name: 'Will fill the application' })).toBeDisabled()
  await panel.close()

  // Same tab, another site.
  await page.click('#apply')
  await page.waitForURL('https://apply.hooli-talent.net/form')
  await expect(page.locator('input[name="applicant_given"]')).toHaveValue('Ada', { timeout: 10_000 })

  // A second handoff requires a fresh click, even in a new tab.
  await page.goto('https://jobs.hooli.xyz/analytics-engineer')
  const nextPanel = await context.newPage()
  await nextPanel.goto(`chrome-extension://${extId}/src/sidepanel/index.html?tabId=${tabId}`)
  await nextPanel.getByRole('button', { name: 'Fill the application when it opens' }).click()
  await expect(nextPanel.getByRole('button', { name: 'Will fill the application' })).toBeDisabled()
  await nextPanel.close()
  const [popup] = await Promise.all([context.waitForEvent('page'), page.click('#apply-new')])
  await expect(popup.locator('input[name="applicant_given"]')).toHaveValue('Ada', { timeout: 10_000 })
  await popup.close()
  await page.close()
})

test('A multi-step form that keeps changing and its address fills each step, and the panel keeps up', async () => {
  // Like Workday: a clock that never stops changing the page, and "Next" swaps
  // in a loading screen, then the next step, at the same address.
  const form = readFileSync(join(FIX, 'custom.html'), 'utf8').match(/<form>[\s\S]*<\/form>/)![0]
  await context.route('https://apply.stepco.net/**', (route) =>
    route.fulfill({
      contentType: 'text/html',
      body: `<title>Apply | Stepco</title><h1>Data Analyst</h1><span id="clock"></span><div id="step">${form}</div><button id="next">Next</button>
        <script>
          setInterval(() => { document.getElementById('clock').textContent = String(Date.now()) }, 100)
          document.getElementById('next').onclick = () => {
            document.getElementById('step').innerHTML = '<p>Loading…</p>'
            setTimeout(() => { document.getElementById('step').innerHTML = ${JSON.stringify(form)} }, 1500)
          }
        </script>`,
    }),
  )
  const page = await context.newPage()
  await page.goto('https://apply.stepco.net/apply')
  const tabId = await worker.evaluate(async () => (await chrome.tabs.query({ url: 'https://apply.stepco.net/*' }))[0].id!)
  const panel = await context.newPage()
  await panel.goto(`chrome-extension://${extId}/src/sidepanel/index.html?tabId=${tabId}`)
  await panel.getByRole('button', { name: 'Fill this page' }).click()
  await expect(page.locator('input[name="applicant_given"]')).toHaveValue('Ada', { timeout: 10_000 })

  await page.click('#next')
  // The loading screen has no form: the panel says so, then catches up when the step appears.
  await expect(panel.getByRole('button', { name: 'Will fill the application' })).toBeVisible({ timeout: 10_000 })
  await expect(page.locator('input[name="applicant_given"]')).toHaveValue('Ada', { timeout: 10_000 })
  await expect(page.locator('input[name="contact"]')).toHaveValue('ada@example.com')
  await expect(panel.getByRole('button', { name: 'Fill this page' })).toBeEnabled({ timeout: 10_000 })
  await panel.close()
  await page.close()
})

test('"Since last time" is one line until you open it', async () => {
  const page = await context.newPage()
  await page.goto('https://jobs.lever.co/globex/1b2c3d4e/apply')
  const tabId = await worker.evaluate(async () => (await chrome.tabs.query({ url: 'https://jobs.lever.co/*' }))[0].id!)
  const panel = await context.newPage()
  await panel.goto(`chrome-extension://${extId}/src/sidepanel/index.html?tabId=${tabId}`)
  await panel.evaluate(async () => {
    const db = await new Promise<IDBDatabase>((res, rej) => {
      const r = indexedDB.open('zipply')
      r.onsuccess = () => res(r.result)
      r.onerror = () => rej(r.error)
    })
    const tx = db.transaction(['events', 'unlogged'], 'readwrite')
    for (let i = 0; i < 12; i++)
      tx.objectStore('events').put({ id: `e${i}`, appId: `a${i}`, company: `Company ${i}`, title: 'Analyst', from: 'Applied', to: 'Interview', at: Date.now() - i * 1000, seen: false, kind: 'change', note: '' })
    // Old news is left out.
    tx.objectStore('events').put({ id: 'old', appId: 'x', company: 'Old Co', title: 'Analyst', from: 'Applied', to: 'Rejected', at: Date.now() - 30 * 86_400_000, seen: false, kind: 'change', note: '' })
    await new Promise((r) => (tx.oncomplete = r))
    // Start collapsed (it remembers if you opened it before).
    localStorage.removeItem('zipply-since-open')
  })
  await panel.reload()
  const since = panel.getByTestId('since-last-time')
  await expect(since).toContainText('12 status updates', { timeout: 15_000 })
  await expect(panel.getByText('Company 0')).toHaveCount(0)
  await since.getByRole('button', { name: /Since last time/ }).click()
  await expect(panel.getByText('Company 0', { exact: true })).toBeVisible()
  await expect(panel.getByText('Company 5', { exact: true })).toHaveCount(0)
  await expect(panel.getByText('and 7 more')).toBeVisible()
  await expect(panel.getByText('Old Co')).toHaveCount(0)
  await since.getByRole('button', { name: 'Clear all' }).click()
  await expect(since).toHaveCount(0)
  await panel.close()
  await page.close()
})

test('Fills a tab holding a dead copy from before Zipply reloaded', async () => {
  // docs.google.com is excluded, so no content script loads there by itself:
  // the page ends up like a tab after an update, marked but with no live copy.
  await context.route('https://docs.google.com/forms/**', (r) => r.fulfill({ contentType: 'text/html', body: readFileSync(join(FIX, 'custom.html'), 'utf8') }))
  const page = await context.newPage()
  await page.goto('https://docs.google.com/forms/d/stale/viewform')
  const tabId = await worker.evaluate(async () => (await chrome.tabs.query({ url: 'https://docs.google.com/*' }))[0].id!)
  // The marker an older build left behind.
  await worker.evaluate((id) => chrome.scripting.executeScript({ target: { tabId: id }, func: () => void ((window as { __zipply?: unknown }).__zipply = true) }), tabId)

  const panel = await context.newPage()
  await panel.goto(`chrome-extension://${extId}/src/sidepanel/index.html?tabId=${tabId}`)
  await panel.getByRole('button', { name: 'Fill this page' }).click({ timeout: 15_000 })
  await expect(page.locator('input[name="applicant_given"]')).toHaveValue('Ada', { timeout: 10_000 })
  await panel.close()
  await page.close()
})

test('The panel follows you through Handshake listings', async () => {
  await context.route('https://app.joinhandshake.com/**', (r) => r.fulfill({ contentType: 'text/html', body: readFileSync(join(FIX, 'handshake.html'), 'utf8') }))
  const page = await context.newPage()
  await page.goto('https://app.joinhandshake.com/job-search/111?page=1&per_page=25')
  const tabId = await worker.evaluate(async () => (await chrome.tabs.query({ url: 'https://app.joinhandshake.com/*' }))[0].id!)
  const panel = await context.newPage()
  await panel.goto(`chrome-extension://${extId}/src/sidepanel/index.html?tabId=${tabId}`)
  await expect(panel.getByText('Data Analyst', { exact: true }).first()).toBeVisible({ timeout: 15_000 })
  await expect(panel.getByText('Globex', { exact: true }).first()).toBeVisible()
  // The clipped description is opened, and the listing gets a real score (not just the section count).
  await expect(page.locator('[data-hook="right-content"] button[aria-label^="Show less"]')).toHaveCount(1, { timeout: 10_000 })
  await expect(page.locator('[data-hook="right-content"] h1 [data-zipply-pill="111"]')).toHaveText(/^\d+ · /, { timeout: 10_000 })
  const pillText = (id: string) => page.locator(`[data-hook="right-content"] h1 [data-zipply-pill="${id}"]`).evaluate((el) => el.shadowRoot?.textContent ?? '')
  const first = await pillText('111')

  // Another listing: same page, new address, new pane. The panel catches up by itself.
  await page.click('[data-hook="job-result-card | 222"]')
  await expect(panel.getByText('Backend Engineer', { exact: true }).first()).toBeVisible({ timeout: 10_000 })
  await expect(panel.getByText('Initech', { exact: true }).first()).toBeVisible()
  await expect(panel.getByText('Data Analyst', { exact: true })).toHaveCount(0)
  await expect(page.locator('[data-hook="right-content"] h1 [data-zipply-pill="222"]')).toHaveText(/^\d+ · /, { timeout: 10_000 })
  // Different jobs, different scores (the bug gave every job the same 15).
  expect(await pillText('222')).not.toBe(first)
  // And "Apply" from here carries the new job.
  const job = await worker.evaluate(async (id) => ((await chrome.storage.session.get(`job:${id}`))[`job:${id}`] as { posting: { title: string } }).posting.title, tabId)
  expect(job).toBe('Backend Engineer')
  await panel.close()
  await page.close()
})

test('Logs applications Handshake says you made', async () => {
  const applied = () =>
    worker.evaluate(
      () =>
        new Promise<{ company: string; title: string; dateApplied: string }[]>((res) => {
          const r = indexedDB.open('zipply')
          r.onsuccess = () => {
            const q = r.result.transaction('applied').objectStore('applied').getAll()
            q.onsuccess = () => res(q.result)
          }
        }),
    )
  const titles = async () => (await applied()).map((a) => `${a.company}: ${a.title}`)
  const today = await worker.evaluate(() => new Date().toLocaleDateString('en-CA'))

  // A job you applied to inside Handshake shows "Applied on …" and nothing else.
  await context.route('https://app.joinhandshake.com/**', (r) => r.fulfill({ contentType: 'text/html', body: readFileSync(join(FIX, 'handshake.html'), 'utf8') }))
  const page = await context.newPage()
  await page.goto('https://app.joinhandshake.com/job-search/333?page=1&per_page=25')
  await expect.poll(titles, { timeout: 15_000 }).toContain('Umbrella: ML Engineer')
  const row = (await applied()).find((a) => a.company === 'Umbrella')!
  expect(row.dateApplied).toBe(today)
  // Jobs you only looked at aren't logged.
  await page.click('[data-hook="job-result-card | 222"]')
  await page.waitForTimeout(2500)
  expect(await titles()).not.toContain('Initech: Backend Engineer')
  await page.close()

  // Your list of applications fills in the ones that were missed, once each,
  // and leaves out those from before you started tracking.
  await context.unroute('https://app.joinhandshake.com/**')
  await context.route('https://app.joinhandshake.com/**', (r) => r.fulfill({ contentType: 'text/html', body: readFileSync(join(FIX, 'handshake-apps.html'), 'utf8') }))
  const apps = await context.newPage()
  await apps.goto('https://app.joinhandshake.com/apps?page=1&per_page=25')
  await expect.poll(titles, { timeout: 15_000 }).toEqual(expect.arrayContaining(['Avery: Analyst', 'The Brite Group, Inc.: AI/ML Engineer']))
  await apps.reload()
  await apps.waitForTimeout(2500)
  const all = await titles()
  expect(all.filter((t) => t === 'Avery: Analyst')).toHaveLength(1)
  expect(all).not.toContain('Old Co: Data Analyst')
  await apps.close()
  await context.unroute('https://app.joinhandshake.com/**')
})

test("Scores and logs jobs on LinkedIn's newer layout", async () => {
  const applied = () =>
    worker.evaluate(
      () =>
        new Promise<{ company: string; title: string; dateApplied: string; ats: string }[]>((res) => {
          const r = indexedDB.open('zipply')
          r.onsuccess = () => {
            const q = r.result.transaction('applied').objectStore('applied').getAll()
            q.onsuccess = () => res(q.result)
          }
        }),
    )
  const titles = async () => (await applied()).map((a) => `${a.company}: ${a.title}`)
  const today = await worker.evaluate(() => new Date().toLocaleDateString('en-CA'))

  await context.route('https://www.linkedin.com/jobs/search-results/**', (r) => r.fulfill({ contentType: 'text/html', body: readFileSync(join(FIX, 'linkedin-new.html'), 'utf8') }))
  const page = await context.newPage()
  await page.goto('https://www.linkedin.com/jobs/search-results/?currentJobId=4485612866&keywords=software%20engineer')
  // The score sits by the open job's title and on its card.
  await expect(page.locator('.detail p.bz2 [data-zipply-pill="4485612866"]')).toHaveText(/^(\d+ · (Apply|Maybe|Skip)|Need more job details)/, { timeout: 10_000 })
  await expect(page.locator('[componentkey="job-card-component-ref-4485612866"][role="button"] p.ay1 [data-zipply-pill="4485612866"]')).toHaveCount(1)
  await expect(page.locator('[data-zipply-pill="4492202347"]')).toHaveCount(0)
  expect(await titles()).not.toContain('BodySpec: Junior Developer')

  // Easy Apply finishes inside the page: the job then shows its Application status.
  await page.evaluate(() => {
    document.getElementById('status-slot')!.innerHTML = '<div><h2>Application status</h2></div><div><p>Application submitted</p><p>1 minute ago</p></div>'
  })
  await expect.poll(titles, { timeout: 15_000 }).toContain('BodySpec: Junior Developer')
  const row = (await applied()).find((a) => a.company === 'BodySpec')!
  expect(row.dateApplied).toBe(today)
  await page.close()
  await context.unroute('https://www.linkedin.com/jobs/search-results/**')

  // The Job tracker's Applied tab fills in the ones that were missed, once each.
  await context.route('https://www.linkedin.com/jobs-tracker/**', (r) => r.fulfill({ contentType: 'text/html', body: readFileSync(join(FIX, 'linkedin-tracker.html'), 'utf8') }))
  const tracker = await context.newPage()
  await tracker.goto('https://www.linkedin.com/jobs-tracker/?stage=applied')
  await expect.poll(titles, { timeout: 15_000 }).toEqual(expect.arrayContaining(['Webull Financial: Database Administrator', 'CGS Federal (Contact Government Services): FSR Engineer']))
  await tracker.reload()
  await tracker.waitForTimeout(2500)
  const all = await titles()
  expect(all.filter((t) => t === 'Webull Financial: Database Administrator')).toHaveLength(1)
  expect(all).not.toContain('Old Co: Data Analyst')
  expect((await applied()).find((a) => a.company === 'Webull Financial')!.dateApplied).toBe(today)
  await tracker.close()
  await context.unroute('https://www.linkedin.com/jobs-tracker/**')
})

test('Reads Amazon jobs, shows only the page in view, and logs your Amazon applications', async () => {
  const applied = () =>
    worker.evaluate(
      () =>
        new Promise<{ company: string; title: string; dateApplied: string; ats: string }[]>((res) => {
          const r = indexedDB.open('zipply')
          r.onsuccess = () => {
            const q = r.result.transaction('applied').objectStore('applied').getAll()
            q.onsuccess = () => res(q.result)
          }
        }),
    )
  await context.route('https://www.amazon.jobs/**', (r) => {
    const path = new URL(r.request().url()).pathname
    if (/\/jobs\/\d+/.test(path)) return r.fulfill({ contentType: 'text/html', body: readFileSync(join(FIX, 'amazon-job.html'), 'utf8') })
    // Dated today: applications from before the first one logged here are left out.
    const day = new Date().toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })
    if (/\/applicant\/?$/.test(path)) return r.fulfill({ contentType: 'text/html', body: readFileSync(join(FIX, 'amazon-applications.html'), 'utf8').replace('Applied: Nov 24, 2026', `Applied: ${day}`) })
    return r.fulfill({ contentType: 'text/html', body: '<!doctype html><title>Job search | Amazon.jobs</title><h1>Find jobs</h1><p>Search results load here.</p>' })
  })
  const page = await context.newPage()
  await page.goto('https://www.amazon.jobs/en/jobs/10386857/software-engineer')
  // A posting with no structured data still gets the Zipply tab and becomes the tab's job.
  await expect(page.locator('zipply-tab')).toHaveCount(1, { timeout: 10_000 })
  await expect.poll(async () => (await jobOf('https://www.amazon.jobs/*'))?.posting.title, { timeout: 10_000 }).toBe('Software Engineer')
  expect((await jobOf('https://www.amazon.jobs/*'))!.posting.company).toBe('Amazon')

  const tabId = await worker.evaluate(async () => (await chrome.tabs.query({ url: 'https://www.amazon.jobs/*' }))[0].id!)
  const panel = await context.newPage()
  await panel.goto(`chrome-extension://${extId}/src/sidepanel/index.html?tabId=${tabId}`)
  await expect(panel.getByText('Software Engineer', { exact: true }).first()).toBeVisible({ timeout: 15_000 })
  await expect(panel.getByText('Amazon', { exact: true }).first()).toBeVisible()

  // Off to a page with no job: the panel shows that page, not the last job.
  await page.goto('https://www.amazon.jobs/en/search?base_query=sde')
  await expect(panel.getByText('This page', { exact: true })).toBeVisible({ timeout: 10_000 })
  await expect(panel.getByText('Software Engineer', { exact: true })).toHaveCount(0)
  await panel.close()

  // Your Applications page logs those the sheet doesn't have, once each, as Amazon's.
  await page.goto('https://www.amazon.jobs/en-US/applicant')
  const titles = async () => (await applied()).map((a) => `${a.company}: ${a.title}`)
  await expect.poll(titles, { timeout: 15_000 }).toContain('Amazon: Software Development Engineer, Early Career - 2027 (US)')
  await page.reload()
  await page.waitForTimeout(2500)
  const all = await applied()
  const sde = all.filter((a) => a.title === 'Software Development Engineer, Early Career - 2027 (US)')
  expect(sde).toHaveLength(1)
  expect(sde[0]).toMatchObject({ company: 'Amazon', dateApplied: await worker.evaluate(() => new Date().toLocaleDateString('en-CA')), ats: 'Amazon' })
  // From before you started tracking: left out.
  expect(all.map((a) => a.title)).not.toContain('Data Engineer')
  await page.close()
  await context.unroute('https://www.amazon.jobs/**')
})

test('Fills a SmartRecruiters form whose fields are inside web components', async () => {
  await context.route('https://jobs.smartrecruiters.com/**', (r) => r.fulfill({ contentType: 'text/html', body: readFileSync(join(FIX, 'smartrecruiters.html'), 'utf8') }))
  await context.route('https://api.smartrecruiters.com/**', (r) =>
    r.fulfill({
      contentType: 'application/json',
      headers: { 'access-control-allow-origin': '*' },
      body: JSON.stringify({ id: '744000156841854', name: 'Data Analyst', company: { name: 'Globex' }, location: { fullLocation: 'Tampa, Florida, United States' }, jobAd: { sections: { jobDescription: { text: '<p>Build dashboards in Tableau on top of SQL, and automate reporting in Python.</p>' } } } }),
    }),
  )
  const page = await context.newPage()
  await page.goto('https://jobs.smartrecruiters.com/oneclick-ui/company/Globex/publication/273278e1-db5f-42fc-b185-71d233cc85b5')
  // Seen as an application (the toolbar dot), though no input is outside a shadow root.
  const tabId = await worker.evaluate(async () => (await chrome.tabs.query({ url: 'https://jobs.smartrecruiters.com/*' }))[0].id!)
  await expect.poll(() => worker.evaluate((id) => chrome.action.getBadgeText({ tabId: id }), tabId), { timeout: 10_000 }).toBe(' ')

  const panel = await context.newPage()
  await panel.goto(`chrome-extension://${extId}/src/sidepanel/index.html?tabId=${tabId}`)
  // The job comes from SmartRecruiters' API.
  await expect(panel.getByText('Data Analyst', { exact: true }).first()).toBeVisible({ timeout: 15_000 })
  await panel.getByRole('button', { name: 'Fill this page' }).click({ timeout: 15_000 })
  const inner = (id: string) => page.locator(`:not(input, textarea)#${id}`).first().evaluate((h) => (h.shadowRoot!.querySelector('input, textarea') as HTMLInputElement).value)
  await expect.poll(() => inner('first-name-input'), { timeout: 10_000 }).toBe('Ada')
  await expect.poll(() => inner('last-name-input'), { timeout: 10_000 }).toBe('Lovelace')
  await expect.poll(() => inner('confirm-email-input'), { timeout: 10_000 }).toBe('ada@example.com')
  await expect.poll(() => page.locator('spl-autocomplete#city-input').evaluate((h) => (h as HTMLElement).dataset.selected ?? ''), { timeout: 10_000 }).toMatch(/^Tampa/)
  await panel.close()
  await page.close()
  await context.unroute('https://jobs.smartrecruiters.com/**')
  await context.unroute('https://api.smartrecruiters.com/**')
})

test('Refill preserves edits and Undo changes only untouched answers on this page', async () => {
  const page = await context.newPage()
  const panel = await context.newPage()
  try {
    await page.goto('https://boards.greenhouse.io/globex/jobs/998877')
    const id = await worker.evaluate(async () => (await chrome.tabs.query({ url: 'https://boards.greenhouse.io/*' }))[0].id!)
    await panel.goto(`chrome-extension://${extId}/src/sidepanel/index.html?tabId=${id}`)
    const fill = panel.getByRole('button', { name: 'Fill this page' })
    await fill.click()
    const undo = panel.getByRole('button', { name: 'Undo last fill' })
    await expect(undo).toBeEnabled({ timeout: 15_000 })
    await expect(page.locator('#phone')).toHaveValue('(813) 555-0100')
    await page.fill('#phone', '8135550187')
    await page.fill('#email', '')
    await fill.click()
    await expect(undo).toBeEnabled()
    await expect(page.locator('#phone')).toHaveValue('8135550187')
    await expect(page.locator('#email')).toHaveValue('')
    await undo.click()
    await expect(page.locator('#first_name')).toHaveValue('')
    await expect(page.locator('#phone')).toHaveValue('8135550187')
    await expect(page.locator('#q3')).toHaveValue('')
    await expect(page.locator('#resume')).toHaveValue('')
    await page.waitForTimeout(1700)
    await expect(page.locator('#first_name')).toHaveValue('')
  } finally {
    await panel.close()
    await page.close()
  }
})

test('Practice uses the local profile and clears on close without changing the tracker', async () => {
  const opts = await context.newPage()
  try {
    await opts.goto(`chrome-extension://${extId}/src/options/index.html`)
    const toggle = opts.getByText('Try a sample application')
    await toggle.click()
    const sample = opts.locator('details').filter({ has: toggle })
    await sample.getByRole('button', { name: 'Fill sample' }).click()
    await expect(sample.locator('input[name=email]')).toHaveValue('ada@example.com')
    await expect(sample.locator('input[name=first_name]')).toHaveValue('Ada')
    await expect(sample.locator('button[type=submit]')).toHaveCount(0)
    await toggle.click()
    await expect(sample.locator('input[name=email]')).toHaveValue('')
  } finally { await opts.close() }
})

test('Review restores masked sensitive answers, reveals the live choice and groups routine fills', async () => {
  const page = await context.newPage()
  const panel = await context.newPage()
  try {
    await page.goto('https://boards.greenhouse.io/globex/jobs/877766')
    await page.locator('#q5').evaluate(el => el.setAttribute('required', ''))
    const id = await worker.evaluate(async () => (await chrome.tabs.query({ url: 'https://boards.greenhouse.io/*' }))[0].id!)
    await panel.goto(`chrome-extension://${extId}/src/sidepanel/index.html?tabId=${id}`)
    await panel.getByRole('button', { name: 'Fill this page' }).click()
    await expect(panel.getByRole('button', { name: 'Undo last fill' })).toBeEnabled()
    const reveal = panel.getByRole('button', { name: /Reveal Will you now/i })
    await expect(reveal).toBeVisible()
    // Dynamic controls outside the application must never reset its review.
    await page.evaluate(() => document.body.insertAdjacentHTML('beforeend', '<input name="outside"><input name="outside2">'))
    await page.waitForTimeout(1300)
    await panel.reload()
    await expect(reveal).toBeVisible()
    const list = panel.locator('ul').filter({ has: reveal })
    await expect(list.locator('li').first()).toContainText('Required and empty')
    await expect(panel.getByText('No', { exact: true })).toHaveCount(0)
    await reveal.click()
    await expect(panel.getByText('No', { exact: true })).toBeVisible()
    await panel.getByRole('button', { name: /Hide Will you now/i }).click()
    await expect(panel.getByText('No', { exact: true })).toHaveCount(0)
    await expect(panel.getByRole('button', { name: /Reveal First Name/i })).toHaveCount(0)
    await panel.getByRole('button', { name: /Show .* other filled answers/ }).click()
    await panel.getByRole('button', { name: /Reveal First Name/i }).click()
    await expect(panel.getByText('Ada', { exact: true })).toBeVisible()
  } finally { await panel.close(); await page.close() }
})

test('Thin posting keeps the chosen resume and local log across reload, dashboard edits and exports', async () => {
  const page = await context.newPage()
  const panel = await context.newPage()
  const opts = await context.newPage()
  try {
    await opts.goto(`chrome-extension://${extId}/src/options/index.html#resumes`)
    const section = opts.locator('#resumes')
    await expect(section.getByText('resume.pdf', { exact: true })).toBeVisible()
    if (!await section.getByText('resume-frontend.docx', { exact: true }).count()) {
      await section.locator('input[type=file]').first().setInputFiles(join(FIX, 'resume-frontend.docx'))
      await expect(section.getByText('resume-frontend.docx', { exact: true })).toBeVisible()
    }
    const description = 'We want someone to help our team.'
    const body = readFileSync(join(FIX, 'greenhouse.html'), 'utf8').replace(/"description":"[^"]*"/, '"description":"' + description + '"').replaceAll('Globex', 'Testlight')
    await page.route('**/jobs/877777', r => r.fulfill({ contentType: 'text/html', body }))
    await page.goto('https://boards.greenhouse.io/testlight/jobs/877777')
    const id = await worker.evaluate(async () => (await chrome.tabs.query({ url: 'https://boards.greenhouse.io/testlight/*' }))[0].id!)
    await panel.goto(`chrome-extension://${extId}/src/sidepanel/index.html?tabId=${id}`)
    await expect(panel.getByText('Need more job details', { exact: true })).toBeVisible()
    await expect(panel.locator('body')).not.toContainText(/Strong match|Suspicious/)
    await expect(panel.getByTestId('resume-ranking')).toHaveCount(0)
    const select = panel.getByLabel('Selected resume')
    const [chosen] = await select.selectOption({ index: 1 })
    await expect.poll(() => worker.evaluate(async id => (await chrome.storage.session.get('job:' + id))['job:' + id]?.resumeId, id)).toBe(chosen)
    await panel.reload()
    await expect(select).toHaveValue(chosen)
    await panel.getByRole('button', { name: 'Log this job' }).click()
    await expect(panel.getByText('Saved locally', { exact: true })).toBeVisible()
    await panel.reload()
    await expect(panel.getByText('Saved locally', { exact: true })).toBeVisible()
    await expect(panel.locator('body')).not.toContainText(/Synced to Sheets|Logged to your sheet/)
    await opts.goto(`chrome-extension://${extId}/src/options/index.html#applications`)
    const search = opts.getByLabel('Search applications')
    await search.fill('Testlight')
    const row = opts.getByRole('button', { name: /Testlight/ })
    await row.click()
    await opts.getByText('Saved job description').click()
    await expect(opts.getByText(description, { exact: true })).toBeVisible()
    await opts.getByLabel('Application status').selectOption('Interview')
    await expect(opts.getByLabel('Confirmed resume used')).toHaveValue('')
    await opts.getByLabel('Confirmed resume used').fill('actual.pdf')
    await opts.getByLabel('Private notes').fill('Bring examples')
    await opts.getByLabel('Follow up on').fill('2025-01-01')
    await opts.getByRole('button', { name: 'Save changes' }).click()
    await expect(row).toContainText('Interview')
    await opts.reload()
    await opts.getByText('Results by resume').click()
    await expect(opts.getByText(/actual.pdf · 1 of 1/)).toBeVisible()
    await search.fill('Bring examples')
    await opts.getByLabel('Filter by status').selectOption('Interview')
    await opts.getByLabel(/Follow-ups due/).check()
    await expect(row).toContainText('2025-01-01')
    const download = opts.waitForEvent('download')
    await opts.getByRole('button', { name: 'Export CSV (1)' }).click()
    expect(readFileSync(await (await download).path(), 'utf8')).toContain('Bring examples')
    await opts.getByRole('button', { name: /^Offer 0/ }).click()
    await expect(row).toHaveCount(0)
    await opts.getByRole('button', { name: /^Due now/ }).click()
    await expect(row).toBeVisible()
    await opts.getByRole('button', { name: 'Clear filters' }).click()
    await expect(opts.getByLabel(/Follow-ups due/)).not.toBeChecked()
  } finally { await opts.close(); await panel.close(); await page.close() }
})

test('Fill quality counts trusted edits, attachments and unexpected fills only with consent', async () => {
  const opts = await context.newPage()
  await opts.goto(`chrome-extension://${extId}/src/options/index.html#quality`)
  const toggle = opts.getByRole('switch', { name: 'Keep local fill statistics' })
  await expect(toggle).not.toBeChecked()
  await toggle.click()
  await expect(toggle).toBeChecked()
  const page = await context.newPage()
  await page.goto('https://boards.greenhouse.io/globex/jobs/987654')
  const id = await worker.evaluate(async () => (await chrome.tabs.query({ url: 'https://boards.greenhouse.io/*' }))[0].id!)
  const panel = await context.newPage()
  await panel.setViewportSize({ width: 340, height: 800 })
  await panel.goto(`chrome-extension://${extId}/src/sidepanel/index.html?tabId=${id}`)
  await panel.getByRole('button', { name: 'Fill this page' }).click()
  const section = opts.locator('#quality')
  const count = (name: string) => section.getByText(name, { exact: true }).locator('..').locator('dd')
  await expect(count('Files attached')).toHaveText('1', { timeout: 15000 })
  await expect(section.getByLabel('Greenhouse')).toBeVisible()
  await expect(count('Fields corrected')).toHaveText('0')
  await page.fill('#phone', '5551234')
  await page.fill('#phone', '55512345')
  await page.locator('#phone').blur()
  await expect(count('Fields corrected')).toHaveText('1')
  await panel.getByRole('button', { name: /Show .* other filled answers/ }).click()
  await panel.getByRole('button', { name: /Reveal First Name/i }).click()
  await panel.getByRole('button', { name: 'Mark unexpected' }).click()
  await expect(count('Unexpected fills')).toHaveText('1')
  await toggle.click()
  await expect(section.getByText('Fields corrected')).toHaveCount(0)
  await toggle.click()
  await expect(count('Files attached')).toHaveText('0')
})

test('Review AI choices and drafts before insertion in a narrow dark panel', async () => {
  await worker.evaluate(() => {
    Object.defineProperty(globalThis, 'LanguageModel', { configurable: true, value: {
      availability: async () => 'available',
      create: async () => ({
        destroy() {},
        prompt: async (_: string, options: { responseConstraint?: object }) => {
          const schema = JSON.stringify(options?.responseConstraint ?? {})
          if (schema.includes('unsupported')) return '{"unsupported":[]}'
          if (schema.includes('mappings')) return '{"mappings":[]}'
          if (schema.includes('index')) return '{"index":1}'
          return 'I built an analytics dashboard.'
        },
      }),
    } })
  })
  const opts = await context.newPage()
  await opts.goto(`chrome-extension://${extId}/src/options/index.html#connections`)
  const drafts = opts.getByRole('switch', { name: /Draft open-ended/ })
  const choices = opts.getByRole('switch', { name: /Suggest multiple-choice/ })
  await drafts.click()
  await expect(drafts).toBeChecked()
  await expect(choices).not.toBeChecked()
  await choices.press('Space')
  await expect(choices).toBeChecked()
  const page = await context.newPage()
  const body = readFileSync(join(FIX, 'custom.html'), 'utf8').replace('</form>', '<label>Which team would you join?<select id="team"><option value="">Select</option><option>Data</option><option>Product</option></select></label></form>')
  await page.route('**/jobs/613', route => route.fulfill({ contentType: 'text/html', body }))
  await page.goto('https://careers.initech.com/jobs/613')
  const id = await worker.evaluate(async () => (await chrome.tabs.query({ url: 'https://careers.initech.com/*' }))[0].id!)
  const panel = await context.newPage()
  await panel.setViewportSize({ width: 320, height: 720 })
  await panel.emulateMedia({ colorScheme: 'dark', reducedMotion: 'reduce' })
  await panel.goto(`chrome-extension://${extId}/src/sidepanel/index.html?tabId=${id}`)
  await panel.getByRole('button', { name: 'Fill this page' }).click()
  await expect(panel.getByRole('button', { name: 'Preview' })).toHaveCount(2, { timeout: 15000 })
  await panel.reload()
  const draft = panel.getByRole('listitem').filter({ hasText: 'Tell us about' })
  const choice = panel.getByRole('listitem').filter({ hasText: 'Which team' })
  await choice.getByText('Preview').click()
  await expect(choice).toContainText('Product')
  await expect(page.locator('#team')).toHaveValue('')
  await choice.getByText('Dismiss').click()
  await expect(choice).toContainText('Dismissed')
  await draft.getByText('Preview').click()
  await expect(draft).toContainText('Profile check complete')
  await expect(page.locator('textarea')).toHaveValue('')
  expect(await panel.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320)
  await draft.getByText('Insert').click()
  await expect(page.locator('textarea')).toHaveValue('I built an analytics dashboard.')
  await expect(page.locator('#team')).toHaveValue('')
  await panel.getByText('Undo last fill').click()
  await expect(page.locator('textarea')).toHaveValue('')
})

const platforms = [
  { name: 'Ashby', url: 'https://jobs.ashbyhq.com/globex/123/application', fixture: 'ashby.html',
    values: { '#_systemfield_name': 'Ada Lovelace', '#_systemfield_email': 'ada@example.com', '#_systemfield_linkedin': 'https://linkedin.com/in/ada', '#_systemfield_resume': '', '#cover': '' } },
  { name: 'Workday', url: 'https://globex.wd1.myworkdayjobs.com/en-US/jobs/job/Analyst_123/apply', fixture: 'workday.html',
    values: { '#fn': 'Ada', '#ln': 'Lovelace', '#jt1': 'Data Analyst Intern', '#co1': 'Acme Corp',
      '[aria-label="From"] [aria-label="Month"]': '05', '[aria-label="To"] [aria-label="Year"]': '2025' } },
  { name: 'Oracle', url: 'https://globex.fa.oraclecloud.com/hcmUI/CandidateExperience/en/sites/CX_1001/job/123/apply', fixture: 'oracle.html',
    values: { '#firstName-7': 'Ada', '#lastName-8': 'Lovelace', '#email-9': 'ada@example.com', '#country-10': 'United States', '#honey-pot-1': '' } },
  { name: 'iCIMS', url: 'https://careers-globex.icims.com/jobs/123/analyst/apply', fixture: 'icims.html',
    values: { '#first': 'Ada', '#last': 'Lovelace', '#mail': 'ada@example.com', '#city': 'Tampa', '#consent': 'on' } },
]
for (const platform of platforms) {
  test('Adapter benchmark · ' + platform.name, async () => {
    const page = await context.newPage()
    if (platform.name === 'Workday') await page.route(platform.url.replace('/apply', ''), r => r.fulfill({ contentType: 'text/html', body: '<h1>Analyst</h1>' }))
    if (platform.name === 'Oracle') await page.route('**/hcmRestApi/**', r => r.fulfill({ json: { items: [{ Title: 'Analyst' }] } }))
    await page.route(platform.url, r => r.fulfill({ contentType: 'text/html', body: readFileSync(join(FIX, platform.fixture), 'utf8') }))
    await page.goto(platform.url)
    const id = await worker.evaluate(async url => (await chrome.tabs.query({ url }))[0].id!, platform.url)
    const panel = await context.newPage()
    await panel.goto(`chrome-extension://${extId}/src/sidepanel/index.html?tabId=${id}`)
    await panel.getByRole('button', { name: 'Fill this page' }).click()
    await expect(panel.getByText(/of \d+ filled/)).toBeVisible({ timeout: 15000 })
    for (const [selector, value] of Object.entries(platform.values)) {
      await expect(page.locator(selector)).toHaveValue(value, { timeout: 12000 })
    }
    if (platform.name === 'iCIMS') await expect(page.locator('#consent')).not.toBeChecked()
    if (platform.name === 'Workday') await expect(page.locator('[data-automation-id="countryDropdown"]')).toHaveText('United States of America')
    if (platform.name === 'Oracle') await expect(page.getByRole('radiogroup', { name: /legally authorized/ }).getByRole('radio', { name: 'Yes' })).toHaveAttribute('aria-checked', 'true')
  })
}

test('Rejected uploads, cleared answers and paste-in text are left for review', async () => {
  const page = await context.newPage()
  const url = 'https://boards.greenhouse.io/globex/jobs/4012345'
  const body = readFileSync(join(FIX, 'greenhouse.html'), 'utf8').replace('</form>', `
    <label>Paste resume<textarea id="resume_text"></textarea></label>
    <label>Cover letter<input id="cover_letter" type="file"></label>
    <script>
      document.querySelector('#resume').onchange = e => { e.target.value = '' }
      document.querySelector('#first_name').onchange = e => { e.target.value = '' }
    </script></form>`)
  await page.route(url, r => r.fulfill({ contentType: 'text/html', body }))
  await page.goto(url)
  await expect.poll(() => worker.evaluate(async () => Object.keys(await chrome.storage.session.get(null)).some(k => k.startsWith('frames:')))).toBe(true)
  const id = await worker.evaluate(async url => (await chrome.tabs.query({ url }))[0].id!, url)
  const { reports } = await worker.evaluate(async id => chrome.tabs.sendMessage(id, { type: 'fill', resumeId: null }, { frameId: 0 }), id)
  for (const key of ['firstName', 'resume']) expect(reports.find((r: { key: string }) => r.key === key)).toMatchObject({ status: 'skipped' })
  for (const selector of ['#resume', '#cover_letter', '#resume_text']) await expect(page.locator(selector)).toHaveValue('')
  expect(await worker.evaluate(async id => (await chrome.storage.session.get('job:' + id))['job:' + id]?.attachment, id)).toBeUndefined()
})
