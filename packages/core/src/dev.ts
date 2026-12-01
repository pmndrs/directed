declare const process: { env: { NODE_ENV?: string } };

// Bundlers replace NODE_ENV, so production builds turn warnings off. Without a
// bundler there is no process and warnings stay on.
function isDevelopment(): boolean {
  try {
    return process.env.NODE_ENV !== 'production';
  } catch {
    return true;
  }
}

export const warningsEnabled = isDevelopment();

export function warn(message: string): void {
  console.warn(`[directed] ${message}`);
}
