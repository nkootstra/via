import { render, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { BarChart, ChartTooltipContent, Stat, StatList } from "./chart.tsx";

const series = [
  { id: "gpt-6-astra", label: "gpt-6-astra" },
  { id: "kimi-k3", label: "kimi-k3" },
  { id: "other", label: "Other", other: true },
];

const points = [
  {
    x: 0,
    values: new Map([
      ["gpt-6-astra", 120],
      ["kimi-k3", 30],
    ]),
  },
  {
    x: 3_600_000,
    values: new Map([
      ["gpt-6-astra", 80],
      ["other", 5],
    ]),
  },
];

// happy-dom lays nothing out, so every element measures 0 by 0 until given a size.
// Recharts sizes its container from clientWidth and clientHeight.
const giveRoom = () => {
  const spies = [
    vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(600),
    vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(200),
  ];

  return { restore: () => spies.forEach((spy) => spy.mockRestore()) };
};

describe("BarChart", () => {
  it("is a figure named by its label, with a legend naming each series", () => {
    render(
      <BarChart
        label="Tokens per hour"
        points={points}
        series={series}
        formatX={(x) => `${x / 3_600_000}h`}
        formatValue={(value) => `${value} tokens`}
      />,
    );

    const figure = screen.getByRole("figure", { name: "Tokens per hour" });
    const legend = within(figure).getByRole("list", { name: "Series" });

    expect(
      within(legend)
        .getAllByRole("listitem")
        .map((item) => item.textContent),
    ).toEqual(["gpt-6-astra", "kimi-k3", "Other"]);
  });

  it("colours the series in order, and the rest grey", () => {
    render(<BarChart label="Tokens" points={points} series={series} />);

    const swatches = within(screen.getByRole("list", { name: "Series" }))
      .getAllByRole("listitem")
      .map((item) => item.querySelector("span")?.getAttribute("style"));

    expect(swatches).toEqual([
      "background-color: var(--via-chart-1);",
      "background-color: var(--via-chart-2);",
      "background-color: var(--via-chart-other);",
    ]);
  });

  it("draws the bars once it has room", async () => {
    const room = giveRoom();

    const { container } = render(
      <BarChart label="Tokens" points={points} series={series} height={200} />,
    );

    await waitFor(() =>
      expect(container.querySelectorAll(".recharts-bar-rectangle").length).toBeGreaterThan(0),
    );

    room.restore();
  });

  it("keeps a series' small share visible next to a large one", async () => {
    const room = giveRoom();

    const { container } = render(
      <BarChart
        label="Tokens"
        points={[
          {
            x: 0,
            values: new Map([
              ["gpt-6-astra", 1_200_000],
              ["kimi-k3", 400],
            ]),
          },
          {
            x: 7_200_000,
            values: new Map([
              ["kimi-k3", 389],
              ["other", 71],
            ]),
          },
          { x: 3_600_000, values: new Map([["gpt-6-astra", 900_000]]) },
        ]}
        series={series}
        height={200}
      />,
    );

    await waitFor(() =>
      expect(container.querySelectorAll(".recharts-rectangle").length).toBeGreaterThan(0),
    );

    const bars = [...container.querySelectorAll(".recharts-rectangle")].map((bar) => ({
      x: Number(bar.getAttribute("x")),
      y: Number(bar.getAttribute("y")),
      height: Number(bar.getAttribute("height")),
    }));

    // Five segments with tokens, none of them too thin to see; the empty ones aren't drawn.
    expect(bars).toHaveLength(5);
    expect(Math.min(...bars.map(({ height }) => height))).toBeGreaterThanOrEqual(3);

    // The last point's two small segments sit on each other, rather than one over the other.
    const [lower, upper] = bars
      .filter(({ x }) => bars.every((bar) => bar.x !== x || bar.height < 10))
      .toSorted((a, b) => b.y - a.y);

    expect(upper?.y).toBeCloseTo((lower?.y ?? 0) - (upper?.height ?? 0));

    room.restore();
  });
});

describe("ChartTooltipContent", () => {
  it("lists the hovered bar's series, largest first, with their total", () => {
    render(
      <ChartTooltipContent
        active
        label={0}
        points={points}
        series={series}
        formatX={(x) => `hour ${x}`}
        formatValue={(value) => `${value} tokens`}
      />,
    );

    expect(screen.getByText("hour 0")).toBeDefined();
    expect(screen.getAllByRole("listitem").map((item) => item.textContent)).toEqual([
      "gpt-6-astra120 tokens",
      "kimi-k330 tokens",
      "Total150 tokens",
    ]);
  });

  it("shows nothing while nothing is hovered", () => {
    const { container } = render(
      <ChartTooltipContent active={false} label={0} points={points} series={series} />,
    );

    expect(container.textContent).toBe("");
  });
});

describe("Stat", () => {
  it("names each figure in a description list", () => {
    render(
      <StatList>
        <Stat label="Requests" value="1,204" detail="12 failed" />
        <Stat label="Cache hit rate" value="41%" />
      </StatList>,
    );

    expect(screen.getAllByRole("term").map((term) => term.textContent)).toEqual([
      "Requests",
      "Cache hit rate",
    ]);

    expect(screen.getAllByRole("definition").map((value) => value.textContent)).toEqual([
      "1,20412 failed",
      "41%",
    ]);
  });
});
