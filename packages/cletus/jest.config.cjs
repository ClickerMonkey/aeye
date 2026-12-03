module.exports = {
  preset: 'ts-jest',
  testEnvironment: 'node',
  roots: ['<rootDir>/src'],
  testTimeout: 30000,
  testMatch: [
    '**/__tests__/**/*.test.ts'
  ],
  testPathIgnorePatterns: [
    '/node_modules/',
    '/dist/'
  ],
  transform: {
    '^.+\\.tsx?$': 'ts-jest',
    '^.+\\.m?jsx?$': 'babel-jest'
  },
  transformIgnorePatterns: [
    'node_modules/(?!(@aeye|uuid|file-type)/)'
  ],
  moduleNameMapper: {
    '^@aeye/(.*)$': '<rootDir>/../$1/src',
    '^(\\.{1,2}/.*)\\.js$': '$1',
    '^file-type$': '<rootDir>/src/__mocks__/file-type.ts',
    // ink and its widgets are pure ESM; the tests only import them (see the mock).
    // embed.ts finds its worker with import.meta (see the mock).
    '^(\.{1,2}/)+embed$': '<rootDir>/src/__mocks__/embed.ts',
    '^ink(-text-input|-select-input|-gradient|-big-text)?$': '<rootDir>/src/__mocks__/ink.ts'
  },
  collectCoverageFrom: [
    'src/**/*.ts',
    '!src/**/*.test.ts',
    '!src/**/__tests__/**',
    '!src/index.ts'
  ],
  globals: {
    'ts-jest': {
      isolatedModules: true
    }
  }
};
