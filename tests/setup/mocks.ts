jest.mock("../../src/lib/mailer", () => ({
  sendMail: jest.fn(),
  trySendMail: jest.fn(),
  verifyMailer: jest.fn(),
}));

// Storage foto di memori: test tidak menulis ke disk / object storage sungguhan.
// Akses isinya lewat tests/helpers/storage.ts.
jest.mock("../../src/lib/storage", () => {
  const actual = jest.requireActual("../../src/lib/storage");
  const files = new Map<string, Buffer>();
  const storage = {
    put: jest.fn(async (key: string, body: Buffer) => {
      files.set(key, body);
    }),
    delete: jest.fn(async (keys: string[]) => {
      for (const key of keys) files.delete(key);
    }),
  };
  return { ...actual, getStorage: () => storage, __memory: { files, storage } };
});
