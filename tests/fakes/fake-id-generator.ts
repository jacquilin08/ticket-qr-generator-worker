import type { IdGenerator } from '../../src/ports/id-generator.js';

export class FakeIdGenerator implements IdGenerator {
  private counter = 0;

  nextUuid(): string {
    this.counter += 1;
    const suffix = this.counter.toString(16).padStart(12, '0');
    return `00000000-0000-4000-8000-${suffix}`;
  }
}
