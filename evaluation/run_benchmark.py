"""Run with python -m evaluation.run_benchmark from the project root."""

import argparse
import asyncio
import csv
import json
import re
import shutil
from pathlib import Path

from backend.evaluation import RESULTS, evaluate, select_scenarios
from backend.llm import Provider


def write_outputs(result: dict, directory: Path) -> None:
    directory.mkdir(parents=True, exist_ok=True)
    benchmark = directory / "benchmark.json"
    benchmark.write_text(json.dumps(result, indent=2) + "\n", encoding="utf-8")
    rows = result["rows"]
    with (directory / "per_scenario.csv").open("w", encoding="utf-8", newline="") as file:
        writer = csv.DictWriter(file, fieldnames=("provider", "model", *rows[0]))
        writer.writeheader()
        writer.writerows({
            **row, "issues": ";".join(row["issues"]),
            "provider": result["provider"], "model": result["model"],
        } for row in rows)

    fields = ("method", "validity_pct", "mean_valid_cost_usd", "mean_valid_power_kw", "median_latency_ms")
    headings = ("Method", "Validity (%)", "Mean valid cost (USD)", "Mean valid power (kW)", "Median elapsed (ms)")
    lines = [headings] + [
        tuple(str(row.get(field)) if row.get(field) is not None else "N/A" for field in fields)
        for row in result["summary"]
    ]
    source = f"Provider: {result['provider']} / {result['model']}. Cases: {result['cases']}."
    if result["mock"]:
        source += " Synthetic mock outputs measure the repair pipeline, not a deployed model."
    table = ["| " + " | ".join(headings) + " |", "| " + " | ".join(["---"] * len(fields)) + " |"]
    table.extend("| " + " | ".join(row) + " |" for row in lines[1:])
    (directory / "summary_table.md").write_text(source + "\n\n" + "\n".join(table) + "\n", encoding="utf-8")
    tex_rows = [" & ".join(cell.replace("%", r"\%") for cell in row) + r" \\" for row in lines]
    (directory / "summary_table.tex").write_text(
        "% " + source + "\n" + r"\begin{tabular}{lrrrr}" + "\n" +
        "\n".join(tex_rows) + "\n" + r"\end{tabular}" + "\n", encoding="utf-8",
    )


def write_plots(result: dict, directory: Path) -> None:
    import matplotlib
    matplotlib.use("Agg")
    from matplotlib import pyplot as plt

    labels = ("Rule-based", "Single attempt", "Validated + repair")
    colors = ("#40665f", "#b36a49", "#1d8d78")
    subtitle = f"{result['provider']} / {result['model']} · {result['cases']} scenarios"
    summary = result["summary"]
    for filename, metric, title, y_label in (
        ("validity_comparison.png", "validity_pct", "Design validity", "Valid designs (%)"),
        ("latency_comparison.png", "median_latency_ms", "Generation time", "Median time (ms)"),
    ):
        fig, ax = plt.subplots(figsize=(7.5, 4.4), layout="constrained")
        ax.bar(labels, [row[metric] or 0 for row in summary], color=colors, zorder=2)
        ax.set_ylabel(y_label)
        if metric == "validity_pct":
            ax.set_ylim(0, 110)
        ax.grid(axis="y", alpha=.25)
        ax.set_title(subtitle, loc="left", fontsize=9)
        fig.suptitle(title, fontsize=15, weight="bold")
        fig.savefig(directory / filename, dpi=225)
        plt.close(fig)

    fig, ax = plt.subplots(figsize=(7.5, 4.4), layout="constrained")
    values = [100 * valid / result["cases"] for valid in result["convergence"]]
    ax.plot(range(len(values)), values, color=colors[2], marker="o")
    ax.set_xticks(range(len(values)))
    ax.set(xlabel="Repairs allowed", ylabel="Valid designs (%)", ylim=(-5, 105))
    ax.grid(alpha=.25)
    ax.set_title(subtitle, loc="left", fontsize=9)
    fig.suptitle("Repair convergence", fontsize=15, weight="bold")
    fig.savefig(directory / "repair_convergence.png", dpi=225)
    plt.close(fig)

    fig, ax = plt.subplots(figsize=(7.5, 4.4), layout="constrained")
    for label, color, row in zip(labels, colors, summary, strict=True):
        if row["mean_valid_cost_usd"] is not None:
            ax.scatter(row["mean_valid_power_kw"], row["mean_valid_cost_usd"],
                       color=color, label=label, s=85, alpha=.8)
    ax.set(xlabel="Mean valid-design power (kW)", ylabel="Mean valid-design cost (USD)")
    ax.set_title(subtitle, loc="left", fontsize=9)
    if ax.collections:
        ax.legend()
    ax.grid(alpha=.25)
    fig.suptitle("Cost and power among valid designs", fontsize=15, weight="bold")
    fig.savefig(directory / "cost_power_tradeoff.png", dpi=225)
    plt.close(fig)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--provider", choices=("mock", "configured"), default="mock")
    parser.add_argument("--limit", type=int, choices=range(1, 41), default=40, metavar="1..40")
    parser.add_argument("--max-retries", type=int, choices=range(4), default=3, metavar="0..3")
    parser.add_argument("--output", type=Path, default=RESULTS)
    args = parser.parse_args()
    provider = Provider("mock", "mock") if args.provider == "mock" else Provider.configured()
    result = asyncio.run(evaluate(provider, select_scenarios(args.limit), args.max_retries))
    slug = re.sub(r"[^a-z0-9_-]", "-", provider.name.lower())
    target = args.output / slug
    write_outputs(result, target)
    write_plots(result, target)
    shutil.copyfile(target / "benchmark.json", args.output / "latest_benchmark.json")
    print(f"{result['cases']} scenarios, {len(result['rows'])} method results. {target}")


if __name__ == "__main__":
    main()
