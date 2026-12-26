import { test as base, expect } from "@playwright/test";
import { InMemoryTauriBackend } from "../../src/test/sqliteHarness";

interface HostInvokeResult {
  ok: boolean;
  value?: unknown;
  error?: string;
}

interface CarjackFixtures {
  backend: InMemoryTauriBackend;
}

export const test = base.extend<CarjackFixtures>({
  backend: async ({ page }, use) => {
    const backend = new InMemoryTauriBackend();

    await page.exposeFunction(
      "__carjackHostInvoke",
      async (
        cmd: string,
        args?: Record<string, unknown>
      ): Promise<HostInvokeResult> => {
        try {
          const value = await backend.invoke(cmd, args ?? {});
          return { ok: true, value };
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err);
          return { ok: false, error: message };
        }
      }
    );

    await page.addInitScript(() => {
      const host = window as unknown as {
        __carjackHostInvoke: (
          cmd: string,
          args?: Record<string, unknown>
        ) => Promise<HostInvokeResult>;
        __TAURI_INTERNALS__: unknown;
      };

      host.__TAURI_INTERNALS__ = {
        invoke: async (cmd: string, args: Record<string, unknown> = {}) => {
          const res = await host.__carjackHostInvoke(cmd, args);
          if (!res.ok) {
            throw new Error(res.error || "Tauri invoke error");
          }
          return res.value;
        },
        transformCallback: () => 0,
        convertFileSrc: (filePath: string) => filePath,
      };
    });

    await use(backend);
    backend.close();
  },
});

export { expect };
