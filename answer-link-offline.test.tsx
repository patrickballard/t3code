// @vitest-environment jsdom
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import * as Cause from "effect/Cause";
import { AsyncResult } from "effect/reactivity";
import { expect, it, vi } from "vite-plus/test";

const host = vi.hoisted(() => ({ answer: "url" as "url" | "gone" | "refused" }));

vi.mock("react-native", () => ({
  Platform: { OS: "ios" },
  Pressable: (props: {
    accessibilityLabel: string;
    disabled?: boolean;
    onPress: () => void;
    children?: ReactNode;
  }) => (
    <button aria-label={props.accessibilityLabel} disabled={props.disabled} onClick={props.onPress}>
      {props.children}
    </button>
  ),
  View: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
}));
vi.mock("expo-image", () => ({
  Image: ({ source }: { source: { uri: string } }) => <img alt="" src={source.uri} />,
}));
vi.mock("../../components/ui/AppText", () => ({
  AppText: ({ children }: { children?: ReactNode }) => <span>{children}</span>,
}));
vi.mock("../../lib/assetImageSource", () => ({
  assetImageSource: (_environmentId: unknown, _resource: unknown, uri: string) => ({ uri }),
}));
vi.mock("../../lib/openExternalUrl", () => ({ tryOpenExternalUrl: vi.fn() }));
vi.mock("@effect/atom-react", () => ({
  useAtomMount: () => undefined,
  useAtomSubscribe: () => undefined,
  useAtomValue: () =>
    host.answer === "url"
      ? AsyncResult.success({ relativeUrl: "/api/assets/file", expiresAt: 1 })
      : AsyncResult.failure(Cause.fail("no url")),
}));
vi.mock("../../state/session", () => ({
  environmentSession: { sessionStateAtom: () => ({}), preparedConnectionValueAtom: () => null },
  usePreparedConnection: () =>
    host.answer === "gone"
      ? { _tag: "None" }
      : { _tag: "Some", value: { httpBaseUrl: "https://host.test" } },
}));
vi.mock("../../state/presentation", () => ({
  useEnvironmentConnection: () => ({
    isReady: true,
    connection: { phase: host.answer === "gone" ? "reconnecting" : "connected", error: null },
  }),
}));
vi.mock("../../state/query", () => ({
  useEnvironmentQuery: () => ({ data: null, error: null }),
}));
vi.mock("../../state/projectClones", () => ({ environmentProjectCloneListAtom: () => null }));
vi.mock("../../connection/runtime", () => ({ connectionAtomRuntime: {} }));
vi.mock("../../connection/catalog", () => ({
  environmentCatalog: { sessionGenerationAtom: () => null },
}));
vi.mock("../../lib/projectFaviconDatabaseCache", () => ({
  projectFaviconDatabaseCache: undefined,
}));
vi.mock("../../state/atom-registry", () => ({ appAtomRegistry: {} }));
vi.mock("@t3tools/client-runtime/state/assets", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@t3tools/client-runtime/state/assets")>()),
  createAssetEnvironmentAtoms: () => ({ createUrl: () => ({}) }),
  createProjectFaviconUrlAtomFamily: () => () => null,
}));
vi.mock("../../state/use-atom-query-runner", () => ({
  useAtomQueryRunner: () => () => undefined,
}));

import { tryOpenExternalUrl } from "../../lib/openExternalUrl";
import { QuestionAnswerHistory } from "./QuestionAnswerHistory";

const attachments = [
  { type: "image", id: "chart", name: "chart.png", mimeType: "image/png", sizeBytes: 1 },
  { type: "file", id: "report", name: "report.pdf", mimeType: "application/pdf", sizeBytes: 1 },
];

it("keeps an answer's image while the host is away, and opens its files only when it is there", async () => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  const element = document.createElement("div");
  document.body.append(element);
  const root = createRoot(element);
  const seen: Record<string, string> = {};
  let step = 0;
  for (const answer of ["url", "gone", "url", "refused"] as const) {
    host.answer = answer;
    step += 1;
    await act(async () =>
      root.render(
        <QuestionAnswerHistory
          environmentId={EnvironmentId.make("answer-environment")}
          entries={[{ id: `q`, question: `Step ${step}`, text: null, attachments }] as never}
        />,
      ),
    );
    seen[`${step} ${answer}`] = [...element.querySelectorAll("button")]
      .map((button) => {
        vi.mocked(tryOpenExternalUrl).mockClear();
        act(() => button.click());
        const opened = vi.mocked(tryOpenExternalUrl).mock.calls.length > 0;
        const picture = button.querySelector("img") ? "picture, " : "";
        return `${button.getAttribute("aria-label")}: ${picture}${opened ? "opens" : "does not open"}`;
      })
      .join(" | ");
  }
  act(() => root.unmount());
  console.log(JSON.stringify(seen, null, 1));
  expect(seen).toEqual({
    "1 url": "chart.png: picture, opens | report.pdf: opens",
    "2 gone": "chart.png: picture, does not open | report.pdf: does not open",
    "3 url": "chart.png: picture, opens | report.pdf: opens",
    "4 refused": "chart.png: does not open | report.pdf: does not open",
  });
});
