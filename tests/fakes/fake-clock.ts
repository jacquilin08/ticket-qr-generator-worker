import type { Clock } from '../../src/ports/clock.js';

export class FakeClock implements Clock {
  private currentMs: number;

  constructor(initialIso = '2026-12-30T12:00:00Z') {
    this.currentMs = Date.parse(initialIso);
  }

  now(): Date {
    return new Date(this.currentMs);
  }

  advanceMs(ms: number): void {
    this.currentMs += ms;
  }

  setIso(iso: string): void {
    this.currentMs = Date.parse(iso);
  }
}
