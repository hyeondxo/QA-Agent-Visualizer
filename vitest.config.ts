import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['tests/**/*.test.ts'],
    globalSetup: ['tests/build.ts', 'tests/temp.ts'],
    // 멈춰 버린 시험을 끊는 시간이지 빠르기를 재는 것이 아니다. 진짜 브라우저를 둘 띄우는 시험은 컴퓨터가 바쁘면 몇 배로 느려진다
    testTimeout: 90_000,
    hookTimeout: 60_000,
    expect: { poll: { timeout: 15_000 } },
  },
});
