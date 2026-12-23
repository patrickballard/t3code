// @vitest-environment jsdom
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { act } from "react";
import { createRoot } from "react-dom/client";
import * as Cause from "effect/Cause";
import { AsyncResult } from "effect/reactivity";
import { expect, it, vi } from "vite-plus/test";

const host = vi.hoisted(() => ({ answer: "url" as "url" | "gone" | "refused" }));

vi.mock("@effect/atom-react", () => ({
  useAtomMount: () => undefined,
  useAtomSubscribe: () => undefined,
  useAtomValue: () =>
    host.answer === "url"
      ? AsyncResult.success({ relativeUrl: "/api/assets/image.png", expiresAt: 1 })
      : AsyncResult.failure(Cause.fail("no url")),
}));
vi.mock("./session", () => ({
  environmentSession: { sessionStateAtom: () => ({}), preparedConnectionValueAtom: () => null },
  usePreparedConnection: () =>
    host.answer === "gone"
      ? { _tag: "None" }
      : { _tag: "Some", value: { httpBaseUrl: "https://host.test" } },
}));
vi.mock("./presentation", () => ({
  useEnvironmentConnection: () => ({
    isReady: true,
    connection: { phase: host.answer === "gone" ? "reconnecting" : "connected", error: null },
  }),
}));
vi.mock("./query", () => ({ useEnvironmentQuery: () => ({ data: null, error: null }) }));
vi.mock("./projectClones", () => ({ environmentProjectCloneListAtom: () => null }));
vi.mock("../connection/runtime", () => ({ connectionAtomRuntime: {} }));
vi.mock("../connection/catalog", () => ({
  environmentCatalog: { sessionGenerationAtom: () => null },
}));
vi.mock("../lib/projectFaviconDatabaseCache", () => ({ projectFaviconDatabaseCache: undefined }));
vi.mock("./atom-registry", () => ({ appAtomRegistry: {} }));
vi.mock("@t3tools/client-runtime/state/assets", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@t3tools/client-runtime/state/assets")>()),
  createAssetEnvironmentAtoms: () => ({ createUrl: () => ({}) }),
  createProjectFaviconUrlAtomFamily: () => () => null,
}));
vi.mock("./use-atom-query-runner", () => ({ useAtomQueryRunner: () => () => undefined }));

import { useAssetUrl } from "./assets";

const environmentId = EnvironmentId.make("asset-environment");
const resource = { _tag: "attachment", attachmentId: "photo" } as const;

function SentImage() {
  return <p>{useAssetUrl(environmentId, resource) ?? "spinner"}</p>;
}

it("keeps a sent image's address until the host refuses it", async () => {
  const element = document.createElement("div");
  const root = createRoot(element);
  const seen: string[] = [];
  for (const answer of ["url", "gone", "url", "refused"] as const) {
    host.answer = answer;
    await act(async () => root.render(<SentImage key="same" />));
    // A new element makes React read the changed answer.
    seen.push(`${answer}: ${element.textContent}`);
  }
  act(() => root.unmount());
  console.log(seen.join("\n"));
  expect(seen[1]).toBe("gone: https://host.test/api/assets/image.png");
  expect(seen[3]).toBe("refused: spinner");
});
