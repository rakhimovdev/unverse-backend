#!/usr/bin/env node

const fs = require("node:fs/promises");
const path = require("node:path");
require("dotenv").config();

const {
    extractTestFromFile,
    getMimeType,
    prepareTestFile
} = require("../services/testImportService");

const GOLDEN_DIR = path.join(__dirname, "..", "tests", "golden");
const SUPPORTED_EXTENSIONS = new Set([".docx", ".pdf", ".txt"]);

const readGoldenFiles = async (directory) => {
    const entries = await fs.readdir(directory, { withFileTypes: true });
    const files = [];
    for (const entry of entries) {
        const entryPath = path.join(directory, entry.name);
        if (entry.isDirectory()) {
            files.push(...(await readGoldenFiles(entryPath)));
        } else if (SUPPORTED_EXTENSIONS.has(path.extname(entry.name).toLowerCase())) {
            files.push(entryPath);
        }
    }
    return files.sort();
};

const expectedPathFor = (filePath) =>
    path.join(
        path.dirname(filePath),
        `${path.basename(filePath, path.extname(filePath))}.expected.json`
    );

const flattenGroups = (result, module) => {
    const sections = module === "listening" ? result.parts || [] : result.passages || [];
    return {
        sections,
        groups: sections.flatMap((section, sectionIndex) =>
            (section.groups || []).map((group) => ({
                section: sectionIndex + 1,
                ...group
            }))
        )
    };
};

const numbersInRange = (range) =>
    Array.from(
        { length: Math.max(0, range.to - range.from + 1) },
        (_, index) => range.from + index
    );

const findActualGroup = (groups, expected) =>
    groups.find((group) =>
        group.section === (expected.section || 1) &&
        group.range?.from === expected.range?.from &&
        group.range?.to === expected.range?.to
    );

const scoreImport = (result, expected) => {
    const module = expected.module === "listening" ? "listening" : "reading";
    const { sections, groups } = flattenGroups(result, module);
    const expectedSections = expected.sections ?? (module === "reading" ? 3 : undefined);
    const sectionScore = expectedSections === undefined
        ? null
        : { passed: sections.length === expectedSections, expected: expectedSections, actual: sections.length };
    const expectedBlocks = expected.blocks || [];
    let blocksPassed = 0;
    let kindsPassed = 0;
    const expectedNumbers = new Set();
    const actualNumbers = new Set();
    let answerChecks = 0;
    let answersPassed = 0;

    expectedBlocks.forEach((block) => {
        const actual = findActualGroup(groups, block);
        if (actual) {
            blocksPassed += 1;
            if (actual.kind === block.kind) kindsPassed += 1;
            numbersInRange(block.range).forEach((number) => expectedNumbers.add(number));
            const actualGroupNumbers = actual.kind === "mcq_multi"
                ? numbersInRange(actual.range)
                : actual.items.map((item) => item.number);
            actualGroupNumbers.forEach((number) => actualNumbers.add(number));

            Object.entries(block.answers || {}).forEach(([number, answer]) => {
                answerChecks += 1;
                const item = actual.items.find((candidate) => candidate.number === Number(number));
                if (item?.answer === answer) answersPassed += 1;
            });
        } else {
            numbersInRange(block.range).forEach((number) => expectedNumbers.add(number));
        }
    });

    return {
        sectionScore,
        blocks: { passed: blocksPassed, total: expectedBlocks.length },
        kinds: { passed: kindsPassed, total: expectedBlocks.length },
        coverage: {
            passed: [...expectedNumbers].filter((number) => actualNumbers.has(number)).length,
            total: expectedNumbers.size
        },
        answers: { passed: answersPassed, total: answerChecks }
    };
};

const main = async () => {
    const files = await readGoldenFiles(GOLDEN_DIR);
    if (!files.length) {
        throw new Error(`No .docx, .pdf, or .txt golden fixtures found in ${GOLDEN_DIR}`);
    }

    let totalUsage = { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 };
    let failed = false;
    for (const filePath of files) {
        let fileUsage = {};
        const expectationPath = expectedPathFor(filePath);
        const expected = JSON.parse(await fs.readFile(expectationPath, "utf8"));
        const buffer = await fs.readFile(filePath);
        const extension = path.extname(filePath).slice(1).toLowerCase();
        const input = await prepareTestFile({
            buffer,
            originalname: path.basename(filePath),
            mimetype: getMimeType(extension),
            size: buffer.length
        });
        const result = await extractTestFromFile(input, {
            module: expected.module || "reading",
            onUsage: (usage) => {
                fileUsage = usage;
            }
        });
        const promptTokens = fileUsage.prompt_tokens ?? fileUsage.input_tokens ?? 0;
        const completionTokens =
            fileUsage.completion_tokens ?? fileUsage.output_tokens ?? 0;
        totalUsage.prompt_tokens += promptTokens;
        totalUsage.completion_tokens += completionTokens;
        totalUsage.total_tokens += fileUsage.total_tokens ?? promptTokens + completionTokens;
        const score = scoreImport(result, expected);
        const sectionOk = !score.sectionScore || score.sectionScore.passed;
        const fileOk =
            sectionOk &&
            score.blocks.passed === score.blocks.total &&
            score.kinds.passed === score.kinds.total &&
            score.coverage.passed === score.coverage.total &&
            score.answers.passed === score.answers.total;
        if (!fileOk) failed = true;
        console.log(JSON.stringify({
            file: path.relative(GOLDEN_DIR, filePath),
            passed: fileOk,
            passages: score.sectionScore,
            blocks: score.blocks,
            kinds: score.kinds,
            questionCoverage: score.coverage,
            answers: score.answers
        }));
    }
    console.log(JSON.stringify({ tokenUsage: totalUsage }));
    if (failed) process.exitCode = 1;
};

main().catch((error) => {
    console.error(`Import evaluation failed: ${error.message}`);
    process.exitCode = 1;
});
