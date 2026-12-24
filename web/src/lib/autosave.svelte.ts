// One editable value of a file on disk that saves itself. `base` is what the disk held when the value was last in step
// with it: a value that differs from it is unsaved, and a disk that differs from it was changed by somebody else.

export interface FieldOptions<T> {
  /** What is compared and saved: two values with the same key are the same on disk. */
  key?: (value: T) => string;
  /** Why this value cannot be saved (yet); empty when it can. */
  invalid?: (value: T) => string;
  send: (value: T) => Promise<unknown>;
  /** Reads the disk again; calls `take`. */
  reload: () => Promise<unknown>;
  /** Runs saves one after the other: two fields of one file share its version. */
  queue: (save: () => Promise<void>) => Promise<void>;
  /** ms after the last keystroke; 0: only when `save` is called. */
  delay: number;
}

export class Field<T> {
  value = $state() as T;
  /** Set when the disk changed under an unsaved value: only the user decides which one stays. */
  theirs = $state.raw<{ value: T }>();
  saving = $state(false);
  saved = $state(false);
  error = $state('');
  #base = $state('');
  #sending: string | undefined;
  #timer: ReturnType<typeof setTimeout> | undefined;
  #options: FieldOptions<T>;

  constructor(disk: T, options: FieldOptions<T>) {
    this.#options = options;
    this.value = disk;
    this.#base = this.#key(disk);
  }

  #key(value: T): string {
    return this.#options.key?.(value) ?? JSON.stringify(value);
  }

  get dirty(): boolean {
    return this.#key(this.value) !== this.#base;
  }

  get hint(): string {
    return (this.dirty && this.#options.invalid?.(this.value)) || '';
  }

  /** What was just read from disk. */
  take(disk: T): void {
    const theirs = this.#key(disk);
    const mine = this.#key(this.value);
    if (theirs === mine || theirs === this.#sending) this.#base = theirs;
    else if (theirs !== this.#base) {
      if (mine !== this.#base) return void (this.theirs = { value: disk });
      this.value = disk;
      this.#base = theirs;
      this.saved = false;
    }
    this.theirs = undefined;
  }

  typed(): void {
    this.saved = false;
    this.error = '';
    clearTimeout(this.#timer);
    if (this.#options.delay) this.#timer = setTimeout(() => void this.save(), this.#options.delay);
  }

  save(): Promise<void> {
    clearTimeout(this.#timer);
    return this.#options.queue(() => this.#push());
  }

  /** Stops a pending debounce, for a value that is about to be deleted. */
  stop(): void {
    clearTimeout(this.#timer);
  }

  keepMine(): void {
    this.#base = this.#key(this.theirs!.value);
    this.theirs = undefined;
    void this.save();
  }

  takeTheirs(): void {
    this.value = this.theirs!.value;
    this.#base = this.#key(this.value);
    this.theirs = undefined;
    this.error = '';
  }

  async #push(retried = false): Promise<void> {
    if (this.theirs || !this.dirty || this.#options.invalid?.(this.value)) return;
    const sent = $state.snapshot(this.value) as T;
    this.#sending = this.#key(sent);
    this.saving = true;
    this.error = '';
    try {
      await this.#options.send(sent);
      this.#base = this.#sending;
      this.saved = true;
      await this.#options.reload();
    } catch (err) {
      // 409: the file changed. Read it; when this value was not what changed, save once more.
      if ((err as { status?: number }).status === 409 && !retried) {
        await this.#options.reload();
        return await this.#push(true);
      }
      this.error = (err as Error).message;
    } finally {
      this.#sending = undefined;
      this.saving = false;
    }
  }
}
