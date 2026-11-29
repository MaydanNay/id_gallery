import fs from 'node:fs/promises'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { login, startTestServer, TEST_LOGIN } from './testServer.js'

const started = await startTestServer()
const base = started?.base ?? ''

describe.skipIf(!started)('API сервера', () => {
  /* внутри блока сервер точно запущен */
  const ctx = started!
  let cookie = ''

  beforeAll(async () => {
    await ctx.pool.query('DELETE FROM admin_sessions')
    await ctx.pool.query("DELETE FROM content_overrides WHERE id LIKE 'test.%'")
    await ctx.pool.query("DELETE FROM products WHERE slug LIKE 'test-%'")
    await ctx.pool.query("DELETE FROM brand_records WHERE slug LIKE 'test-%'")
    await ctx.pool.query("DELETE FROM users WHERE email LIKE '%@audit-test.example'")
    cookie = (await login(base)).cookie
  })

  afterAll(async () => {
    await ctx.pool.query("DELETE FROM content_overrides WHERE id LIKE 'test.%'")
    await ctx.pool.query("DELETE FROM products WHERE slug LIKE 'test-%'")
    await ctx.pool.query("DELETE FROM brand_records WHERE slug LIKE 'test-%'")
    await ctx.pool.query("DELETE FROM users WHERE email LIKE '%@audit-test.example'")
    await ctx.close()
  })

  const send = (
    method: string,
    url: string,
    body?: unknown,
    headers: Record<string, string> = {},
  ) =>
    fetch(`${base}${url}`, {
      method,
      headers: { 'content-type': 'application/json', ...headers },
      body: body === undefined ? undefined : JSON.stringify(body),
    })

  describe('вход администратора', () => {
    it('пускает с логином и паролем из окружения', () => {
      expect(cookie).toMatch(/^id_gallery_admin=[a-f0-9]{64}$/)
    })

    it('не пускает с неверным паролем', async () => {
      const result = await login(base, TEST_LOGIN, 'wrong-password-123')
      expect(result.status).toBe(401)
    })

    it('сообщает о входе по cookie', async () => {
      const response = await fetch(`${base}/api/auth/me`, { headers: { cookie } })
      expect(await response.json()).toEqual({ authed: true, configured: true })
    })

    it('cookie сессии недоступна скриптам и не уходит с чужих сайтов', async () => {
      const response = await send('POST', '/api/auth/login', {
        login: TEST_LOGIN,
        password: process.env.ADMIN_PASSWORD,
      })
      const header = response.headers.get('set-cookie') || ''
      expect(header).toMatch(/HttpOnly/i)
      expect(header).toMatch(/SameSite=Strict/i)
    })

    it('после выхода сессия не действует', async () => {
      const own = (await login(base)).cookie
      await send('POST', '/api/auth/logout', undefined, { cookie: own })
      const response = await fetch(`${base}/api/auth/me`, { headers: { cookie: own } })
      expect((await response.json()).authed).toBe(false)
    })

    it('после смены пароля старые сессии не действуют', async () => {
      const own = (await login(base)).cookie
      const saved = process.env.ADMIN_PASSWORD
      process.env.ADMIN_PASSWORD = 'another-strong-password-7'
      try {
        const response = await fetch(`${base}/api/auth/me`, { headers: { cookie: own } })
        expect((await response.json()).authed).toBe(false)
      } finally {
        process.env.ADMIN_PASSWORD = saved
      }
    })

    it('со слабым паролем в окружении вход отключён', async () => {
      const saved = process.env.ADMIN_PASSWORD
      process.env.ADMIN_PASSWORD = 'admin123'
      try {
        const result = await login(base, TEST_LOGIN, 'admin123')
        expect(result.status).toBe(503)
      } finally {
        process.env.ADMIN_PASSWORD = saved
      }
    })
  })

  describe('права и защита', () => {
    it('без входа изменения запрещены', async () => {
      const response = await send('PUT', '/api/content/test.field', { value: 'x' })
      expect(response.status).toBe(401)
    })

    it('запрос с чужого сайта отклоняется', async () => {
      const response = await send(
        'PUT',
        '/api/content/test.field',
        { value: 'x' },
        { cookie, origin: 'https://evil.example' },
      )
      expect(response.status).toBe(403)
    })

    it('запрос со своего адреса проходит', async () => {
      const response = await send(
        'PUT',
        '/api/content/test.field',
        { value: 'Текст' },
        { cookie, origin: base },
      )
      expect(response.status).toBe(200)
      const values = (await (await fetch(`${base}/api/content`)).json()).values
      expect(values['test.field']).toBe('Текст')
    })

    it('CORS не разрешён', async () => {
      const response = await fetch(`${base}/api/content`, {
        headers: { origin: 'https://evil.example' },
      })
      expect(response.headers.get('access-control-allow-origin')).toBeNull()
    })

    it('отдаёт заголовки безопасности', async () => {
      const response = await fetch(`${base}/api/health`)
      expect(response.headers.get('x-content-type-options')).toBe('nosniff')
      expect(response.headers.get('x-frame-options')).toBe('SAMEORIGIN')
      expect(response.headers.get('x-powered-by')).toBeNull()
    })

    it('не принимает неверный id поля', async () => {
      const response = await send('PUT', '/api/content/..%2Fetc', { value: 'x' }, { cookie })
      expect(response.status).toBe(400)
    })
  })

  describe('загрузка файлов', () => {
    const upload = (name: string, type: string, body = 'data') => {
      const form = new FormData()
      form.append('file', new Blob([body], { type }), name)
      return fetch(`${base}/api/upload`, { method: 'POST', body: form, headers: { cookie } })
    }

    it('расширение берётся из типа файла, а не из имени', async () => {
      const response = await upload('x.html', 'image/png')
      const data = await response.json()
      expect(response.status).toBe(200)
      expect(data.url).toMatch(/^\/uploads\/admin-\d+-[a-f0-9]+\.png$/)
      await fs.rm(path.join(process.env.UPLOAD_DIR || 'uploads', path.basename(data.url)), {
        force: true,
      })
    })

    it('не принимает html', async () => {
      const response = await upload('x.html', 'text/html')
      expect(response.status).toBe(400)
    })

    it('без входа загрузка запрещена', async () => {
      const form = new FormData()
      form.append('file', new Blob(['x'], { type: 'image/png' }), 'x.png')
      const response = await fetch(`${base}/api/upload`, { method: 'POST', body: form })
      expect(response.status).toBe(401)
    })
  })

  describe('товары', () => {
    const product = {
      name: 'Тестовый диван',
      brandSlug: 'test-brand',
      categorySlug: 'sofas',
      price: '100000',
    }

    it('цена скрыта от посетителей и видна в админке', async () => {
      const saved = await send(
        'PUT',
        '/api/products/test-sofa',
        { data: product, published: true },
        { cookie },
      )
      expect(saved.status).toBe(200)
      const find = async (headers: Record<string, string>) =>
        (await (await fetch(`${base}/api/products`, { headers })).json()).items.find(
          (item: { slug: string; data: { price?: string } }) => item.slug === 'test-sofa',
        )
      expect((await find({})).data.price).toBeUndefined()
      expect((await find({ cookie })).data.price).toBe('100000')
    })

    it('посетителю вместо цен — их порядок для сортировки', async () => {
      const put = (slug: string, price: string) =>
        send('PUT', `/api/products/${slug}`, { data: { ...product, price }, published: true }, { cookie })
      expect((await put('test-cheap', '50 000 ₸')).status).toBe(200)
      expect((await put('test-pricey', '1,2 млн ₸')).status).toBe(200)
      expect((await put('test-on-request', 'по запросу')).status).toBe(200)
      const items: { slug: string; data: { price?: string; priceRank?: number } }[] = (
        await (await fetch(`${base}/api/products`)).json()
      ).items
      const rank = (slug: string) => items.find((item) => item.slug === slug)?.data
      expect(rank('test-cheap')).toMatchObject({ priceRank: 1 })
      expect(rank('test-sofa')).toMatchObject({ priceRank: 2 })
      expect(rank('test-pricey')).toMatchObject({ priceRank: 3 })
      expect(rank('test-on-request')?.priceRank).toBeUndefined()
      expect(items.some((item) => 'price' in item.data)).toBe(false)
      for (const slug of ['test-cheap', 'test-pricey', 'test-on-request']) {
        await send('DELETE', `/api/products/${slug}`, undefined, { cookie })
      }
    })

    it('не сохраняет товар без названия', async () => {
      const response = await send(
        'PUT',
        '/api/products/test-empty',
        { data: { ...product, name: ' ' }, published: true },
        { cookie },
      )
      expect(response.status).toBe(400)
    })
  })
  describe('скрытые записи не попадают в публичный ответ', () => {
    const draft = {
      name: 'Секретная новинка',
      brandSlug: 'test-brand',
      categorySlug: 'sofas',
      shortDescription: 'ещё не анонсирована',
      price: '10 000',
    }

    it('товар: посетитель видит только slug и published=false, админ — всё', async () => {
      expect(
        (await send('PUT', '/api/products/test-draft', { data: draft, published: false }, { cookie })).status,
      ).toBe(200)
      expect(
        (await send('PUT', '/api/products/test-shown', { data: { ...draft, name: 'Видимый', price: '100 000' }, published: true }, { cookie })).status,
      ).toBe(200)
      const find = async (slug: string, headers: Record<string, string> = {}) =>
        (await (await fetch(`${base}/api/products`, { headers })).json()).items.find(
          (item: { slug: string }) => item.slug === slug,
        )
      const anon = await find('test-draft')
      expect(anon).toEqual({ slug: 'test-draft', published: false, data: {} })
      expect(JSON.stringify(await (await fetch(`${base}/api/products`)).json())).not.toContain('Секретная новинка')
      expect((await find('test-draft', { cookie })).data.name).toBe('Секретная новинка')
      expect((await find('test-draft', { cookie })).data.price).toBe('10 000')
      // опубликованный товар по-прежнему отдаётся с данными
      expect((await find('test-shown')).data.name).toBe('Видимый')
    })

    it('цена скрытого товара не влияет на порядок цен посетителя', async () => {
      const items: { slug: string; data: { priceRank?: number } }[] = (
        await (await fetch(`${base}/api/products`)).json()
      ).items
      // цена скрытого товара самая низкая (10 000), но посетитель её не должен «чувствовать»: видимый товар (100 000) — первый по порядку
      expect(items.find((item) => item.slug === 'test-shown')?.data.priceRank).toBe(1)
    })

    it('бренд: посетитель видит только slug и published=false, админ — всё', async () => {
      expect(
        (await send('PUT', '/api/brand-records/test-hidden-brand', { data: { name: 'Секретный бренд' }, published: false }, { cookie })).status,
      ).toBe(200)
      expect(
        (await send('PUT', '/api/brand-records/test-shown-brand', { data: { name: 'Открытый бренд' }, published: true }, { cookie })).status,
      ).toBe(200)
      const get = async (headers: Record<string, string> = {}) =>
        (await (await fetch(`${base}/api/brand-records`, { headers })).json()).items as {
          slug: string
          published: boolean
          data: { name?: string }
        }[]
      const anon = await get()
      expect(anon.find((item) => item.slug === 'test-hidden-brand')).toEqual({ slug: 'test-hidden-brand', published: false, data: {} })
      expect(JSON.stringify(anon)).not.toContain('Секретный бренд')
      expect(anon.find((item) => item.slug === 'test-shown-brand')?.data.name).toBe('Открытый бренд')
      expect((await get({ cookie })).find((item) => item.slug === 'test-hidden-brand')?.data.name).toBe('Секретный бренд')
    })
  })

  describe('аккаунты посетителей: адрес не выдаётся временем и счётчиком', () => {
    const post = (path: string, body: unknown) => send('POST', path, body)
    const median = (values: number[]) => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)]
    const timeLogin = async (email: string) => {
      const start = performance.now()
      const response = await post('/api/account/login', { email, password: 'wrong-password-1' })
      expect(response.status).toBe(401)
      return performance.now() - start
    }

    it('вход: время ответа не зависит от того, зарегистрирован ли адрес', async () => {
      const known = 'known-user@audit-test.example'
      expect((await post('/api/account/register', { name: 'Known', email: known, password: 'Passw0rd!123' })).status).toBe(201)
      const existing: number[] = []
      const missing: number[] = []
      for (let i = 0; i < 6; i += 1) {
        existing.push(await timeLogin(known))
        missing.push(await timeLogin(`nobody-${i}@audit-test.example`))
      }
      // до исправления неизвестный адрес отвечал в ~20 раз быстрее (нет scrypt); допускаем разброс до 2 раз
      expect(median(missing)).toBeGreaterThan(median(existing) * 0.5)
    })

    it('регистрация: удачная регистрация не сбрасывает счётчик, проверка адресов ограничена', async () => {
      const results: number[] = []
      for (let i = 0; i < 12; i += 1) {
        // всегда один и тот же занятый адрес: каждый запрос — попытка узнать, зарегистрирован ли он
        const response = await post('/api/account/register', {
          name: 'Probe',
          email: 'known-user@audit-test.example',
          password: 'Passw0rd!123',
        })
        results.push(response.status)
      }
      expect(results).toContain(429)
      expect(results.indexOf(429)).toBeLessThanOrEqual(10)
    })
  })
  describe('укрепление: кэш, второй рубеж против CSRF, ключи текстов, сессии, загрузка', () => {
    it('ответы API не кэшируются общим кэшем', async () => {
      for (const url of ['/api/products', '/api/brand-records', '/api/auth/me', '/api/account/me', '/api/news']) {
        const response = await fetch(`${base}${url}`)
        expect(response.headers.get('cache-control'), url).toBe('private, no-store')
      }
    })

    it('Sec-Fetch-Site: cross-site отклоняется, same-origin проходит', async () => {
      const cross = await send('POST', '/api/auth/logout', undefined, { 'sec-fetch-site': 'cross-site' })
      expect(cross.status).toBe(403)
      const same = await send('POST', '/api/auth/logout', undefined, { 'sec-fetch-site': 'same-origin' })
      expect(same.status).toBe(200)
    })

    it('ключи прототипа не считаются слотами текстов', async () => {
      const put = await send('PUT', '/api/texts', { texts: { constructor: 'x', toString: 'y' } }, { cookie })
      expect(put.status).toBe(200)
      const rows = await ctx.pool.query("SELECT id FROM site_texts WHERE id IN ('constructor', 'toString')")
      expect(rows.rowCount).toBe(0)
      const overrides = (await (await fetch(`${base}/api/texts`)).json()).overrides
      expect(Object.hasOwn(overrides, 'constructor')).toBe(false)
      expect((await send('DELETE', '/api/texts/constructor', undefined, { cookie })).status).toBe(404)
    })

    it('при входе удаляются сессии, выданные при другом логине или пароле', async () => {
      const stale = 'e'.repeat(64)
      await ctx.pool.query(
        "INSERT INTO admin_sessions (token, expires_at, credentials) VALUES ($1, now() + interval '1 day', 'old-credentials')",
        [stale],
      )
      expect((await login(base)).status).toBe(200)
      const left = await ctx.pool.query('SELECT 1 FROM admin_sessions WHERE token = $1', [stale])
      expect(left.rowCount).toBe(0)
      cookie = (await login(base)).cookie
    })

    it('загрузка: лишнее поле формы — ошибка запроса (400), а не сбой сервера', async () => {
      const form = new FormData()
      form.append('other', new Blob([new Uint8Array([137, 80, 78, 71])], { type: 'image/png' }), 'a.png')
      const response = await fetch(`${base}/api/upload`, { method: 'POST', body: form, headers: { cookie } })
      expect(response.status).toBe(400)
    })
  })
})
