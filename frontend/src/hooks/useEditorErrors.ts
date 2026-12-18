import { useCallback, useState } from 'react';

/**
 * Blocking errors of the YAML editors of a form, keyed by chart and field (#756):
 * `${chart.key}:${field}`, or `${index}:${field}` where charts never move or go away.
 * An editor that unmounts does not report: clear the errors of a removed chart.
 */
export function useEditorErrors() {
  const [errors, setErrors] = useState<Record<string, string>>({});

  const report = useCallback((key: string, message: string | null) => {
    setErrors((prev) => {
      if ((prev[key] ?? null) === message) return prev;
      const next = { ...prev };
      if (message) next[key] = message;
      else delete next[key];
      return next;
    });
  }, []);

  return { errors, report };
}

export const EDITOR_ERROR_HINT = 'Fix the YAML errors before you save.';
