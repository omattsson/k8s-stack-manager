import { StrictMode, useEffect } from 'react';
import { describe, it, expect } from 'vitest';
import { render } from '@testing-library/react';

let mounts = 0;
const Counter = ({ n }: { n: number }) => {
  useEffect(() => { mounts += 1; }, []);
  return <span>{n}</span>;
};

describe('themed render (test/setup.ts)', () => {
  it('runs effects twice for a StrictMode root and keeps the tree on rerender', () => {
    mounts = 0;
    const { rerender } = render(<StrictMode><Counter n={1} /></StrictMode>);
    expect(mounts).toBe(2);
    rerender(<StrictMode><Counter n={2} /></StrictMode>);
    expect(mounts).toBe(2);
  });
});
