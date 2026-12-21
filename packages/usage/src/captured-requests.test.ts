import { BunFileSystem } from "@effect/platform-bun";
import { describe, expect, it, layer } from "@effect/vitest";
import { Duration, Effect, Fiber, FileSystem, Option, Predicate, Stream, Tracer } from "effect";
import { TestClock } from "effect/testing";
import { CapturedRequests } from "./captured-requests.ts";
import type { CapturedRequest } from "./entry.ts";

const DAY = 24 * 60 * 60 * 1000;

const captured = (overrides: Partial<CapturedRequest> = {}): CapturedRequest => ({
  requestId: "r1",
  capturedAt: 10 * DAY,
  endpoint: "chat/completions",
  request: { model: "gpt-6", messages: [{ role: "user", content: "hello" }] },
  upstreamErrors: [
    { seq: 0, status: 429, body: { error: { code: "rate_limit_exceeded" } } },
    { seq: 1, status: null, body: "upstream went away" },
  ],
  redactions: [{ kind: "openai-key", count: 1 }],
  truncated: false,
  sizeBytes: 64,
  ...overrides,
});

const store = <A, E>(body: (requests: CapturedRequests["Service"]) => Effect.Effect<A, E>) =>
  Effect.flatMap(CapturedRequests, body).pipe(Effect.provide(CapturedRequests.layerMemory));

/** `store` with the clock already at `now`, so its prune doesn't catch up. */
const storeAt = <A, E>(
  now: number,
  body: (requests: CapturedRequests["Service"]) => Effect.Effect<A, E>,
) => Effect.andThen(TestClock.setTime(now), store(body));

/** Whether any file beside `path`, the database's own, its WAL and the rest, holds `text`. */
const leftAnywhere = (path: string, text: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const directory = path.slice(0, path.lastIndexOf("/"));

    // The WAL is read before the database: the store's own prune may checkpoint between the two
    // reads, copying the WAL into the database and then emptying it. Read the other way round,
    // a row could be in neither copy: not yet in the database read, and gone from the WAL read.
    const files = (yield* fs.readDirectory(directory)).toSorted(
      (a, b) => Number(b.endsWith("-wal")) - Number(a.endsWith("-wal")),
    );

    const contents = yield* Effect.forEach(files, (file) => fs.readFile(`${directory}/${file}`));

    return contents.some((bytes) => new TextDecoder("latin1").decode(bytes).includes(text));
  });

describe("CapturedRequests", () => {
  it.effect("gives back a captured request as it was kept", () =>
    store((requests) =>
      Effect.gen(function* () {
        yield* requests.keep(captured());

        expect(yield* requests.get("r1")).toEqual(Option.some(captured()));
        expect(yield* requests.get("r2")).toEqual(Option.none());
      }),
    ),
  );

  it.effect("gives back the latest of requests that share an id", () =>
    store((requests) =>
      Effect.gen(function* () {
        yield* requests.keep(captured({ capturedAt: 1 }));
        yield* requests.keep(captured({ capturedAt: 2, endpoint: "responses" }));

        expect(yield* requests.get("r1")).toEqual(
          Option.some(captured({ capturedAt: 2, endpoint: "responses" })),
        );
      }),
    ),
  );

  it.effect("says which of some requests it has", () =>
    store((requests) =>
      Effect.gen(function* () {
        yield* requests.keep(captured({ requestId: "a" }));
        yield* requests.keep(captured({ requestId: "c" }));

        expect(yield* requests.which(["a", "b", "c"])).toEqual(["a", "c"]);
        expect(yield* requests.which([])).toEqual([]);
      }),
    ),
  );

  // A conversation can have more turns than SQLite takes parameters. Bun's SQLite takes
  // 500,000, too many to send in a test that runs in time, so it counts the parameters
  // the query binds: as many as the ids would fail a long enough conversation.
  it.effect("says which of many requests it has, with a fixed number of parameters", () =>
    store((requests) =>
      Effect.gen(function* () {
        yield* requests.keep(captured({ requestId: "r-999" }));
        const ids = Array.from({ length: 1_000 }, (_, i) => `r-${i}`);
        const spans: Array<Tracer.NativeSpan> = [];

        const tracer = Tracer.make({
          span(options) {
            const span = new Tracer.NativeSpan(options);
            spans.push(span);

            return span;
          },
        });

        expect(yield* requests.which(ids).pipe(Effect.withTracer(tracer))).toEqual(["r-999"]);

        const statements = spans.flatMap((span) => {
          const text = span.attributes.get("db.query.text");

          return Predicate.isString(text) ? [text] : [];
        });

        expect(statements).toHaveLength(1);
        expect(statements[0]?.split("?").length).toBeLessThan(10);
      }),
    ),
  );

  it.effect("forgets every request it cleared, and says how many", () =>
    store((requests) =>
      Effect.gen(function* () {
        yield* requests.keep(captured({ requestId: "a" }));
        yield* requests.keep(captured({ requestId: "b" }));

        expect(yield* requests.clear).toBe(2);
        expect(yield* requests.which(["a", "b"])).toEqual([]);
      }),
    ),
  );

  it.effect("signals at once, then after each request kept and each clear", () =>
    store((requests) =>
      Effect.gen(function* () {
        const seen = yield* requests.changes.pipe(
          Stream.take(3),
          Stream.runCollect,
          Effect.forkChild,
        );

        yield* Effect.yieldNow;
        yield* requests.keep(captured());
        yield* requests.clear;

        expect(yield* Fiber.join(seen)).toHaveLength(3);
      }),
    ),
  );
});

describe("CapturedRequests retention", () => {
  it.effect("forgets requests captured more than 7 days ago, and only those", () => {
    const now = 100 * DAY;

    return storeAt(now, (requests) =>
      Effect.gen(function* () {
        yield* requests.keep(captured({ requestId: "old", capturedAt: now - 7 * DAY - 1 }));
        yield* requests.keep(captured({ requestId: "edge", capturedAt: now - 7 * DAY }));
        yield* requests.keep(captured({ requestId: "new", capturedAt: now - DAY }));

        yield* requests.prune;

        expect(yield* requests.which(["old", "edge", "new"])).toEqual(["edge", "new"]);
      }),
    );
  });

  it.effect("never gives back a request past its 7 days, even before the prune", () =>
    Effect.gen(function* () {
      const requests = yield* CapturedRequests;
      yield* requests.keep(captured({ capturedAt: 0 }));
      yield* TestClock.adjust(Duration.days(7));
      expect(yield* requests.which(["r1"])).toEqual(["r1"]);
      expect(Option.isSome(yield* requests.get("r1"))).toBe(true);

      // Past its 7 days, though the hourly prune hasn't come round to it yet.
      yield* TestClock.adjust(Duration.millis(1));
      expect(yield* requests.which(["r1"])).toEqual([]);
      expect(yield* requests.get("r1")).toEqual(Option.none());
    }).pipe(Effect.provide(CapturedRequests.layerMemory)),
  );

  it.effect("prunes every hour while it runs", () =>
    Effect.gen(function* () {
      const requests = yield* CapturedRequests;
      yield* requests.keep(captured({ capturedAt: 0 }));
      yield* TestClock.adjust(Duration.days(7));
      expect(yield* requests.which(["r1"])).toEqual(["r1"]);

      yield* TestClock.adjust(Duration.hours(1));
      expect(yield* requests.which(["r1"])).toEqual([]);
    }).pipe(Effect.provide(CapturedRequests.layerMemory)),
  );
});

layer(BunFileSystem.layer)("CapturedRequests file", (withFs) => {
  withFs.effect("keeps the database readable by its owner only, and across a restart", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = `${yield* fs.makeTempDirectoryScoped()}/nested/bodies.db`;
      const open = CapturedRequests.layer(path);

      yield* Effect.flatMap(CapturedRequests, (requests) => requests.keep(captured())).pipe(
        Effect.provide(open),
      );

      expect(((yield* fs.stat(path)).mode & 0o777).toString(8)).toBe("600");

      const found = yield* Effect.flatMap(CapturedRequests, (requests) => requests.get("r1")).pipe(
        Effect.provide(open),
      );

      expect(found).toEqual(Option.some(captured()));
    }),
  );

  const prompt = "a prompt that must not outlive its delete";

  withFs.effect("leaves no trace of what it cleared in any of its files, the WAL included", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = `${yield* fs.makeTempDirectoryScoped()}/bodies.db`;

      yield* Effect.gen(function* () {
        const requests = yield* CapturedRequests;
        yield* requests.keep(captured({ request: { input: prompt } }));
        expect(yield* leftAnywhere(path, prompt)).toBe(true);

        yield* requests.clear;
        expect(yield* leftAnywhere(path, prompt)).toBe(false);
      }).pipe(Effect.provide(CapturedRequests.layer(path)));
    }),
  );

  withFs.effect("leaves no trace of what it pruned in any of its files, the WAL included", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = `${yield* fs.makeTempDirectoryScoped()}/bodies.db`;

      yield* Effect.gen(function* () {
        const requests = yield* CapturedRequests;
        yield* requests.keep(captured({ capturedAt: 0, request: { input: prompt } }));
        yield* requests.keep(captured({ requestId: "r2", capturedAt: 8 * DAY }));
        yield* TestClock.setTime(8 * DAY);

        yield* requests.prune;
        expect(yield* requests.which(["r1", "r2"])).toEqual(["r2"]);
        expect(yield* leftAnywhere(path, prompt)).toBe(false);
      }).pipe(Effect.provide(CapturedRequests.layer(path)));
    }),
  );
});
