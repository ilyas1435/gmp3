import { DEFAULT_PLAYLIST_SETTINGS, MAX_PLAYLIST_CONCURRENCY } from "./download-settings";

type QueueTask<T> = () => Promise<T>;

interface QueueEntry {
  jobId: number;
  task: QueueTask<void>;
  resolve: () => void;
  reject: (error: unknown) => void;
}

/** Bounds full playlist jobs; pending jobs are restored from saved state after restarts. */
export class YouTubePlaylistQueue {
  private concurrency: number = DEFAULT_PLAYLIST_SETTINGS.playlistQueueConcurrency;
  private readonly active = new Set<number>();
  private readonly pending: QueueEntry[] = [];

  get waitingCount(): number {
    return this.pending.length;
  }

  get activeCount(): number {
    return this.active.size;
  }

  setConcurrency(value: number): void {
    if (!Number.isInteger(value) || value < 1 || value > MAX_PLAYLIST_CONCURRENCY) {
      throw new RangeError(`Playlist concurrency must be a whole number between 1 and ${MAX_PLAYLIST_CONCURRENCY}.`);
    }
    this.concurrency = value;
    this.drain();
  }

  enqueue(jobId: number, task: QueueTask<void>): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      this.pending.push({ jobId, task, resolve, reject });
      this.drain();
    });
  }

  cancel(jobId: number): boolean {
    const index = this.pending.findIndex((entry) => entry.jobId === jobId);
    if (index < 0) return false;
    const [entry] = this.pending.splice(index, 1);
    entry.resolve();
    return true;
  }

  private drain(): void {
    while (this.active.size < this.concurrency && this.pending.length > 0) {
      const entry = this.pending.shift()!;
      this.active.add(entry.jobId);
      const releaseSlot = () => {
        this.active.delete(entry.jobId);
        this.drain();
      };
      Promise.resolve().then(entry.task).then(
        () => { releaseSlot(); entry.resolve(); },
        (error: unknown) => { releaseSlot(); entry.reject(error); },
      );
    }
  }
}

export const youtubePlaylistQueue = new YouTubePlaylistQueue();
export const otherPlaylistQueue = new YouTubePlaylistQueue();