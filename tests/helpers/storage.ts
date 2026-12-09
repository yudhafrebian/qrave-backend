import * as storageModule from "../../src/lib/storage";

// Storage tiruan dari tests/setup/mocks.ts.
type MemoryStorage = {
  files: Map<string, Buffer>;
  storage: { put: jest.Mock; delete: jest.Mock };
};

export const memoryStorage = (storageModule as unknown as { __memory: MemoryStorage }).__memory;
