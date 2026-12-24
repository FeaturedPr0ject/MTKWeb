export class MtkCrasher {
  constructor(preloader, options = {}) {
    this.preloader = preloader;
    this.onProgress = options.onProgress || (() => {});
    this.attempts = [];
  }

  async run(reconnect, options = {}) {
    if (typeof reconnect !== "function") {
      throw new Error("A USB reconnect handler is required for MTK crash attempts.");
    }
    if (!this.preloader?.info) throw new Error("A completed Preloader.init() result is required.");

    const force = options.force === true;
    const mode = options.mode;
    const current = this.preloader.info;
    if (!force && current.isBrom && current.meid) {
      return { success: true, alreadyBrom: true, preloader: this.preloader, attempts: [] };
    }

    const modes = mode === undefined || mode === null ? [0, 1, 2, 3] : [mode];
    for (const crashMode of modes) {
      this.onProgress("MTK crasher: trying crash mode " + crashMode + "…");
      const attempt = { mode: crashMode, commandSent: false, reconnectDetected: false, error: null };
      try {
        await this.preloader.crash(crashMode);
        attempt.commandSent = true;
      } catch (error) {
        attempt.error = error.message;
      }
      this.attempts.push(attempt);

      this.onProgress("Crash mode " + crashMode + " finished. Waiting for USB re-enumeration…");
      let next = null;
      try {
        next = await reconnect({ mode: crashMode, previous: this.preloader });
      } catch (error) {
        attempt.reconnectError = error.message;
      }
      if (next?.info) {
        attempt.reconnectDetected = true;
        this.preloader = next;
        if (next.info.isBrom) {
          this.onProgress("BROM mode detected after crash mode " + crashMode + ".");
          return {
            success: true,
            alreadyBrom: false,
            preloader: next,
            attempts: this.attempts
          };
        }
      }
    }

    return {
      success: false,
      alreadyBrom: false,
      preloader: this.preloader,
      attempts: this.attempts
    };
  }
}
