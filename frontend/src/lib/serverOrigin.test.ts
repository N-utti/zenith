import { afterEach, expect, it, vi } from 'vitest'

afterEach(() => {
  vi.unstubAllEnvs()
  vi.resetModules()
  localStorage.clear()
})

/** 오리진은 모듈이 한 번 정하고 붙잡아 둔다. 경우마다 모듈을 새로 읽는다. */
async function origin() {
  vi.resetModules()
  return (await import('./serverOrigin')).serverOrigin()
}

it('배포본은 저장소의 서버 주소를 읽지 않고 빌드 값만 쓴다', async () => {
  localStorage.setItem('zenith.serverOrigin', 'https://evil.example')
  vi.stubEnv('VITE_SERVER_ORIGIN', 'https://192.168.219.8/')
  vi.stubEnv('DEV', false)
  expect(await origin()).toBe('https://192.168.219.8')
})

it('개발 빌드는 저장소의 서버 주소를 먼저 본다', async () => {
  localStorage.setItem('zenith.serverOrigin', 'https://dev.example/')
  vi.stubEnv('VITE_SERVER_ORIGIN', 'https://192.168.219.8')
  vi.stubEnv('DEV', true)
  expect(await origin()).toBe('https://dev.example')
})
