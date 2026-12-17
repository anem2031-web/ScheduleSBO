import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { getQueryKey } from "@trpc/react-query";
import { afterEach, describe, expect, it, vi } from "vitest";
import { trpc } from "@/lib/trpc";
import { photoBatches, useWorkerPhotos, WorkerPhoto } from "./WorkerPhoto";

const supervisor = {
  id: 7,
  role: "supervisor" as const,
  permissions: ["workers:read"],
  accessScope: { costCenterIds: [3] },
};
const workers = [{ id: 17 }, { id: 11 }];

afterEach(() => vi.unstubAllGlobals());

describe("worker photos", () => {
  it("uses stable batches of at most 100 IDs even if workers change order", () => {
    const list = Array.from({ length: 103 }, (_, index) => ({ id: index + 1 }));
    const batches = photoBatches(supervisor, [...list, ...workers, { id: 0 }]);
    expect(batches.map((batch) => batch.length)).toEqual([100, 3]);
    expect(batches.flat()).toEqual(list.map(({ id }) => id));
    expect(photoBatches(supervisor, list.reverse())).toEqual(batches);
  });

  it("skips unauthorized reads and limits workers to their own photo", () => {
    expect(photoBatches(null, workers)).toEqual([]);
    expect(
      photoBatches({ ...supervisor, permissions: ["schedule:read"] }, workers),
    ).toEqual([]);
    const self = {
      role: "worker" as const,
      permissions: ["workers:read:self"],
    };
    expect(photoBatches(self, workers)).toEqual([]);
    expect(photoBatches({ ...self, workerId: 11 }, workers)).toEqual([[11]]);
  });

  it("isolates matched thumbnails and clears them on link changes or errors", async () => {
    vi.stubGlobal("React", React);
    const queryClient = new QueryClient();
    const client = trpc.createClient({ links: [] });
    const render = (viewer = supervisor) => {
      function List() {
        const photos = useWorkerPhotos(viewer, workers);
        return React.createElement(WorkerPhoto, {
          jpeg: photos[17],
          name: "محمد علي",
        });
      }
      return renderToStaticMarkup(
        React.createElement(trpc.Provider, {
          client,
          queryClient,
          children: React.createElement(
            QueryClientProvider,
            { client: queryClient },
            React.createElement(List),
          ),
        }),
      );
    };
    try {
      expect(render()).toContain("م ع");
      const [query] = queryClient.getQueryCache().getAll();
      queryClient.setQueryData(query.queryKey, {
        items: [{ workerId: 11, jpeg: "other" }],
      });
      expect(render()).not.toContain("<img");
      queryClient.setQueryData(query.queryKey, {
        items: [{ workerId: 17, jpeg: "sample" }],
      });
      expect(render()).toContain("data:image/jpeg;base64,sample");
      expect(render({ ...supervisor, id: 8 })).not.toContain("<img");
      expect(
        render({ ...supervisor, accessScope: { costCenterIds: [4] } }),
      ).not.toContain("<img");
      expect(render({ ...supervisor, permissions: [] })).not.toContain("<img");
      await queryClient.resetQueries({
        queryKey: getQueryKey(trpc.workers.photos.list),
      });
      expect(render()).not.toContain("<img");
      queryClient.setQueryData(query.queryKey, {
        items: [{ workerId: 17, jpeg: "sample" }],
      });
      query.setState({ status: "error", error: new Error("Forbidden") });
      expect(render()).toContain("م ع");
    } finally {
      queryClient.clear();
    }
  });
});
