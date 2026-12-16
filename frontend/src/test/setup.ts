import '@testing-library/jest-dom/vitest';
import { StrictMode, createElement, isValidElement, type ComponentType, type ReactNode } from 'react';
import { vi } from 'vitest';

// The app always renders inside the app theme, and the design A parts read
// `theme.palette.tokens`. Every `render` gets that theme (`renderHook` does not); a test's own ThemeProvider still wins.
vi.mock('@testing-library/react', async (importOriginal) => {
  const rtl = await importOriginal<typeof import('@testing-library/react')>();
  const { ThemeProvider } = await import('@mui/material/styles');
  const { createAppTheme } = await import('../theme');
  const theme = createAppTheme('light');
  const render = ((ui: Parameters<typeof rtl.render>[0], options?: Parameters<typeof rtl.render>[1]) => {
    const Inner = options?.wrapper as ComponentType<{ children: ReactNode }> | undefined;
    const wrapper = ({ children }: { children: ReactNode }) =>
      createElement(ThemeProvider, { theme }, Inner ? createElement(Inner, null, children) : children);
    // React runs effects twice only when StrictMode is the root, so a test's StrictMode stays outermost.
    if (isValidElement<{ children: ReactNode }>(ui) && ui.type === StrictMode) {
      return rtl.render(ui.props.children, { ...options, wrapper, reactStrictMode: true });
    }
    return rtl.render(ui, { ...options, wrapper });
  }) as typeof rtl.render;
  return { ...rtl, render };
});

/**
 * Node.js 22+ ships a built-in `localStorage` (via `--localstorage-file`) that
 * lacks a proper `clear()` method and conflicts with jsdom's implementation.
 * Replace it with a Map-backed mock so all test files get a working localStorage.
 */
if (typeof globalThis.localStorage === 'undefined' || typeof globalThis.localStorage.clear !== 'function') {
  const store = new Map<string, string>();
  const mockLocalStorage: Storage = {
    getItem(key: string): string | null {
      return store.get(key) ?? null;
    },
    setItem(key: string, value: string): void {
      store.set(key, String(value));
    },
    removeItem(key: string): void {
      store.delete(key);
    },
    clear(): void {
      store.clear();
    },
    get length(): number {
      return store.size;
    },
    key(index: number): string | null {
      const keys = Array.from(store.keys());
      return keys[index] ?? null;
    },
  };
  Object.defineProperty(globalThis, 'localStorage', {
    value: mockLocalStorage,
    writable: true,
    configurable: true,
  });
}
