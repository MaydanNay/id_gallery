import { describe, expect, it } from 'vitest'
import { isAllowedLinkUrl, isAllowedMediaUrl } from '../mediaUrl.js'

describe('проверка ссылок', () => {
  it('обычные пути и адреса проходят', () => {
    for (const ok of ['/uploads/a.png', '/brands/x', 'https://example.com/a', 'http://example.com', '']) {
      expect(isAllowedLinkUrl(ok), ok).toBe(true)
    }
    expect(isAllowedMediaUrl('/uploads/a.png')).toBe(true)
  })

  it('«/\\t/evil.com» не проходит: браузер превратил бы его в «//evil.com»', () => {
    for (const bad of ['/\t/evil.com', '/\n/evil.com', '/a\u0001b', '/a\u007fb', '/a\\b']) {
      expect(isAllowedLinkUrl(bad), JSON.stringify(bad)).toBe(false)
      expect(isAllowedMediaUrl(bad), JSON.stringify(bad)).toBe(false)
    }
  })

  it('чужие протоколы по-прежнему отклоняются', () => {
    for (const bad of ['javascript:alert(1)', 'data:text/html,1', '//evil.com', 'mailto:a@b.c']) {
      expect(isAllowedLinkUrl(bad), bad).toBe(false)
    }
  })
})
