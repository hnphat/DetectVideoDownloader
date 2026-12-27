import fs from 'fs';
import path from 'path';
import { app } from 'electron';
import type { AppSettings } from '../src/types/media';

function getDefaultDownloadDir(): string {
  try {
    return path.join(app.getPath('downloads'), 'DetectVideoDownloader');
  } catch {
    return path.join(process.cwd(), 'downloads');
  }
}

export class SettingsStore {
  private filePath: string;
  private settings: AppSettings;

  constructor() {
    this.filePath = path.join(app.getPath('userData'), 'settings.json');
    this.settings = this.load();
  }

  private getDefaults(): AppSettings {
    return {
      downloadDir: getDefaultDownloadDir(),
      concurrency: 12,
      autoRemuxMp4: true,
      showFloatingButton: true,
      homeUrl: 'https://hlsjs.video-dev.org/demo/'
    };
  }

  private load(): AppSettings {
    const defaults = this.getDefaults();
    try {
      if (fs.existsSync(this.filePath)) {
        const raw = fs.readFileSync(this.filePath, 'utf-8');
        const parsed = JSON.parse(raw) as Partial<AppSettings> & { settingsVersion?: number };
        const migratedConcurrency =
          !parsed.settingsVersion && parsed.concurrency === 6
            ? defaults.concurrency
            : parsed.concurrency;
        return {
          ...defaults,
          ...parsed,
          concurrency: Math.min(32, Math.max(1, Number(migratedConcurrency) || defaults.concurrency))
        };
      }
    } catch {
      // Fallback to defaults on corrupted file
    }
    return defaults;
  }

  get(): AppSettings {
    return { ...this.settings };
  }

  update(partial: Partial<AppSettings>): AppSettings {
    this.settings = {
      ...this.settings,
      ...partial
    };
    this.settings.concurrency = Math.min(32, Math.max(1, Number(this.settings.concurrency) || 12));
    try {
      fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
      fs.writeFileSync(
        this.filePath,
        JSON.stringify({ ...this.settings, settingsVersion: 2 }, null, 2),
        'utf-8'
      );
    } catch (err) {
      console.error('Failed to persist settings:', err);
    }
    return this.get();
  }
}
