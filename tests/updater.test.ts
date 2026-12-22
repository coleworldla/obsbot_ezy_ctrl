import { EventEmitter } from 'node:events';
import { beforeEach, describe, expect, it, vi } from 'vitest';

/** electron-updater as it behaves: a failed check emits 'error' and then rejects. */
class FakeAutoUpdater extends EventEmitter {
  fail: Error | null = null;
  downloadPromise: Promise<unknown> | null = null;
  checkForUpdates = async () => {
    this.emit('checking-for-update');
    if (this.fail) {
      this.emit('error', this.fail);
      throw this.fail;
    }
    return { downloadPromise: this.downloadPromise };
  };
  quitAndInstall = vi.fn();
}
const auto = new FakeAutoUpdater();
vi.mock('electron', () => ({ app: { isPackaged: true } }));
vi.mock('electron-updater', () => ({ autoUpdater: auto }));
const { Updater } = await import('../src/main/updater');

beforeEach(() => {
  auto.removeAllListeners();
  auto.fail = null;
  auto.downloadPromise = null;
});

describe('Updater', () => {
  it('explains a missing release feed instead of showing the raw 404', async () => {
    auto.fail = new Error('HttpError: 404 "method: GET url: https://example.invalid/releases.atom"');
    expect(await new Updater().check()).toMatchObject({ state: 'error', message: expect.stringContaining('no public release feed') });
  });

  it('keeps an update that is ready to install when a later check fails', async () => {
    const u = new Updater();
    await u.check();
    auto.emit('update-downloaded', { version: '9.9.9' });
    auto.fail = new Error('net::ERR_INTERNET_DISCONNECTED');
    expect(await u.check()).toMatchObject({ state: 'downloaded', version: '9.9.9' });
    u.install();
    await new Promise((r) => setImmediate(r));
    expect(auto.quitAndInstall).toHaveBeenCalled();
  });

  it('a download that fails is reported once, not also as an unhandled rejection', async () => {
    const unhandled = vi.fn();
    process.on('unhandledRejection', unhandled);
    auto.downloadPromise = Promise.reject(new Error('download broke'));
    await new Updater().check();
    await new Promise((r) => setTimeout(r, 20));
    process.off('unhandledRejection', unhandled);
    expect(unhandled).not.toHaveBeenCalled();
  });
});
