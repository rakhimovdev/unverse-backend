const READING_HEADING =
    /(?:(?:READING[ \t]+)?PASSAGE|SECTION|TEXT)[ \t]*(1|2|3|4|ONE|TWO|THREE|FOUR)\b(?:[ \t]*[:.\u2013\u2014-][ \t]*)?/gi;
const LISTENING_HEADING = /^\s*(PART|SECTION)\s*([1-4])\b.*$/i;
const QUESTION_BOUNDARY =
    /^\s*Questions?\s+(\d+)(?:\s*(?:[\u2013\u2014-]|to)\s*(\d+)|\s+and\s+(\d+))?\b.*$/i;
const QUESTION_RANGE =
    /^\s*Questions?\s+(\d+)\s*(?:[\u2013\u2014-]|to)\s*(\d+)\b.*$/i;
const ANSWER_KEY_LINE = /^\s*(?:ANSWER\s*KEY|ANSWERS?|KEY)\s*(?::|$)/i;
const GENERIC_INSTRUCTION_LINE =
    /^\s*You should spend\b.*\bQuestions?\s+\d+/i;
const NUMBER_WORDS = { ONE: 1, TWO: 2, THREE: 3, FOUR: 4 };

const normalizeLines = (text) =>
    String(text || "").replace(/\r\n?/g, "\n").split("\n");

const findAnswerKeyIndex = (lines) =>
    lines.findIndex((line) => ANSWER_KEY_LINE.test(line));

const parseNumber = (rawNumber) =>
    Number(rawNumber) || NUMBER_WORDS[String(rawNumber).toUpperCase()];

const getReadingHeadings = (lines, sourceEnd = lines.length) => {
    const headings = [];
    lines.slice(0, sourceEnd).forEach((line, lineIndex) => {
        if (GENERIC_INSTRUCTION_LINE.test(line)) return;
        const headingPattern = new RegExp(READING_HEADING.source, "gi");
        let match;
        while ((match = headingPattern.exec(line))) {
            const prefix = line.slice(0, match.index);
            if (
                prefix.trim() &&
                !/[\t|][ \t]*$/.test(prefix) &&
                !/[:\u2013\u2014-][ \t]*$/.test(prefix) &&
                !/^\s*\d+[.)]\s*$/.test(prefix)
            ) {
                continue;
            }

            const numberMatch = match[0].match(
                /(?:PASSAGE|SECTION|TEXT)[ \t]*(1|2|3|4|ONE|TWO|THREE|FOUR)\b/i
            );
            if (!numberMatch) continue;

            const title = line
                .slice(match.index + match[0].length)
                .replace(/^[ \t|,:;.\u2013\u2014-]+/, "")
                .trim();
            headings.push({
                number: parseNumber(numberMatch[1]),
                line: line.trim(),
                lineIndex,
                markerOffset: match.index,
                contentOffset: match.index + match[0].length,
                title
            });
        }
    });
    return headings;
};

const countReadingPassageHeadings = (text) => {
    const lines = normalizeLines(text);
    const answerKeyIndex = findAnswerKeyIndex(lines);
    return new Set(getReadingHeadings(
        lines,
        answerKeyIndex < 0 ? lines.length : answerKeyIndex
    ).map(({ number }) => number)).size;
};

const stripGenericInstructions = (lines) =>
    lines.filter((line) => !GENERIC_INSTRUCTION_LINE.test(line));

const isReadingHeadingLine = (line) =>
    /(?:READING[ \t]+)?(?:PASSAGE|SECTION|TEXT)[ \t]*(?:1|2|3|4|ONE|TWO|THREE|FOUR)\b/i.test(
        line
    );

const isStructuralQuestionLine = (line) =>
    QUESTION_BOUNDARY.test(line) ||
    LISTENING_HEADING.test(line) ||
    ANSWER_KEY_LINE.test(line) ||
    isReadingHeadingLine(line) ||
    /^\s*(?:Complete\b|Choose\b|Label\b|Do the following\b|Answer the questions\b|Which paragraph\b)/i.test(
        line
    ) ||
    /^\s*(?:Question\s+\d+|\d{1,2}(?:[.)]|\s+\S)|\([A-H]\)|[A-H][.)]|Example\b|(?:•|[-–*▪])\s*)/i.test(
        line
    );

const isStandaloneHeading = (line) =>
    line.length <= 70 &&
    line.split(/\s+/).length <= 9 &&
    !/[.!?:;”"]$/.test(line) &&
    /^(?:[A-Z][a-z]+|[A-Z]{2,})(?:\s+(?:[A-Z][a-z]+|[A-Z]{2,}|of|the|and|in|on|for|to|a|an))*$/.test(
        line
    );

const endsSentence = (line) => /[.!?:;”"]$/.test(line.trim());

const beginsContinuation = (line) =>
    /^[a-z0-9,(“"']/.test(line.trim()) ||
    /^(?:and|but|or|which|who|that|because|although|while|where|when|as)\b/i.test(
        line.trim()
    );

const unwrapHardWrappedText = (text) =>
    String(text || "")
        .replace(/\r\n?/g, "\n")
        .split(/\n\s*\n/)
        .map((paragraph) => {
            const lines = paragraph
                .split("\n")
                .map((line) => line.replace(/[ \t]+$/g, ""))
                .filter((line) => line.trim());
            if (!lines.length) return "";
            const paragraphs = [];
            let current = "";
            lines.forEach((line) => {
                const currentText = current.trim();
                const lineText = line.trim();
                const currentIsHeading =
                    isReadingHeadingLine(currentText) ||
                    LISTENING_HEADING.test(currentText) ||
                    isStandaloneHeading(currentText) ||
                    /^[A-Z]$/.test(currentText);
                const lineIsHeading =
                    isStandaloneHeading(lineText) || /^[A-Z]$/.test(lineText);
                const isTabularLine = (value) => value.includes("\t");
                if (!current) {
                    current = line;
                    return;
                }
                if (currentIsHeading) {
                    paragraphs.push(current);
                    current = line;
                    return;
                }
                if (
                    isTabularLine(currentText) ||
                    isTabularLine(lineText) ||
                    lineIsHeading ||
                    isStructuralQuestionLine(lineText) ||
                    (isStructuralQuestionLine(currentText) && !beginsContinuation(lineText)) ||
                    isReadingHeadingLine(lineText) ||
                    (endsSentence(currentText) && !beginsContinuation(lineText))
                ) {
                    paragraphs.push(current);
                    current = line;
                    return;
                }
                current = `${current.trimEnd()} ${lineText}`;
            });
            if (current) paragraphs.push(current);
            return paragraphs.join("\n\n");
        })
        .filter(Boolean)
        .join("\n\n");

const normalizeSourceText = (text) => {
    const lines = String(text || "").replace(/\r\n?/g, "\n").split("\n");
    const frequencies = new Map();
    lines.forEach((line) => {
        const key = line.trim().replace(/\s+/g, " ").toLowerCase();
        if (key) frequencies.set(key, (frequencies.get(key) || 0) + 1);
    });
    const filtered = lines.filter((line) => {
        const normalized = line.trim().replace(/\s+/g, " ").toLowerCase();
        if ((frequencies.get(normalized) || 0) < 3) return true;
        if (QUESTION_BOUNDARY.test(line) || LISTENING_HEADING.test(line)) return true;
        if (/^(?:Q(?:uestion)?\s*)?\d{1,2}\b/i.test(line)) return true;
        return (
            normalized.length > 90 ||
            !/^(?:reading\s+)?passage\s+(?:\d+|one|two|three|four)|^(?:ielts|cambridge|academic|general training|page\s*\d+|copyright|questions?\s+\d+)/i.test(
                normalized
            )
        );
    });
    return unwrapHardWrappedText(filtered.join("\n"));
};

const extractTitleAndBody = (sourceLines, heading) => {
    const lines = stripGenericInstructions(sourceLines);
    let title = heading?.title || "";

    if (!title) {
        const titleIndex = lines.findIndex(
            (line) =>
                line.trim() &&
                !/^\uE000H[1-6]\uE001/.test(line.trim())
        );
        if (titleIndex >= 0) {
            title = lines[titleIndex].trim();
            lines.splice(titleIndex, 1);
        }
    }

    return {
        title,
        bodyText: unwrapHardWrappedText(lines.join("\n").trim())
    };
};

const getHeadingContentLines = (lines, heading, endIndex, nextHeading) => {
    const currentLine = lines[heading.lineIndex] || "";
    const sameLineEnd =
        nextHeading?.lineIndex === heading.lineIndex
            ? nextHeading.markerOffset
            : currentLine.length;
    return [
        heading.title
            ? ""
            : currentLine.slice(heading.contentOffset, sameLineEnd),
        ...lines.slice(heading.lineIndex + 1, endIndex)
    ];
};

const getQuestionBoundaryIndex = (lines) =>
    lines.findIndex((line) => QUESTION_BOUNDARY.test(line));

const unwrapQuestionBlock = (text) => {
    const lines = String(text || "").replace(/\r\n?/g, "\n").split("\n");
    const unwrapped = [];
    lines.forEach((line) => {
        const current = line.trimEnd();
        const normalized = current.trim();
        if (!normalized) {
            if (unwrapped.length && unwrapped[unwrapped.length - 1] !== "") {
                unwrapped.push("");
            }
            return;
        }
        const previous = unwrapped[unwrapped.length - 1];
        if (
            !previous ||
            isStructuralQuestionLine(normalized) ||
            (isStructuralQuestionLine(previous) && !beginsContinuation(normalized)) ||
            /^[A-Z]$/.test(normalized) ||
            isStandaloneHeading(previous) ||
            (endsSentence(previous) && !beginsContinuation(normalized))
        ) {
            unwrapped.push(current);
            return;
        }
        unwrapped[unwrapped.length - 1] = `${previous.trimEnd()} ${normalized}`;
    });
    return unwrapped.join("\n").trim();
};

const splitQuestionBlocks = (text) => {
    const lines = normalizeLines(text);
    const boundaries = [];
    lines.forEach((line, index) => {
        const match = line.match(QUESTION_BOUNDARY);
        if (!match) return;
        boundaries.push({
            index,
            from: Number(match[1]),
            to: Number(match[2] || match[3] || match[1])
        });
    });
    return boundaries.map((boundary, index) => {
        const end = boundaries[index + 1]?.index ?? lines.length;
        const rawText = unwrapQuestionBlock(
            lines.slice(boundary.index, end).join("\n")
        );
        return {
            range: { from: boundary.from, to: boundary.to },
            rawText,
            example: /(?:^|\n)\s*(?:example\b|0(?:[.)]|\s|$))/i.test(rawText)
        };
    });
};

const findQuestionRanges = (lines, sourceEnd) => {
    const ranges = [];
    lines.slice(0, sourceEnd).forEach((line, index) => {
        const match = line.match(QUESTION_RANGE);
        if (match) {
            ranges.push({
                start: Number(match[1]),
                end: Number(match[2]),
                index,
                line: line.trim()
            });
        }
    });
    return ranges;
};

const parseQuestionItemNumber = (line) => {
    const match = String(line || "").match(
        /^\s*(?:Question\s+)?(\d{1,2})(?:[.)])?(?:\s+|$)/i
    );
    return match ? Number(match[1]) : null;
};

const isOptionLine = (line) =>
    /^\s*(?:\([A-H]\)|[A-H][.)])\s+\S/i.test(line);

const findQuestionBlockEnd = (lines, range, nextRangeIndex) => {
    const limit = nextRangeIndex ?? lines.length;
    let lastQuestionIndex = -1;
    for (let index = range.index + 1; index < limit; index += 1) {
        const number = parseQuestionItemNumber(lines[index]);
        if (number >= range.start && number <= range.end) {
            lastQuestionIndex = index;
        }
    }
    if (lastQuestionIndex < 0) {
        for (let index = range.index + 1; index < limit; index += 1) {
            if (isReadingHeadingLine(lines[index]) || LISTENING_HEADING.test(lines[index])) {
                return index;
            }
        }
        return limit;
    }

    let sawBlankLine = false;
    for (let index = lastQuestionIndex + 1; index < limit; index += 1) {
        if (isReadingHeadingLine(lines[index])) return index;
        if (!lines[index].trim()) {
            sawBlankLine = true;
            continue;
        }
        if (isOptionLine(lines[index])) {
            sawBlankLine = false;
            continue;
        }
        if (sawBlankLine) return index;
    }
    return limit;
};

const buildHeadingSplit = (lines, headings, sourceEnd, answerKeyIndex) => {
    const sections = headings.map((heading, index) => {
        const nextHeading = headings[index + 1];
        const sectionEnd = nextHeading?.lineIndex ?? sourceEnd;
        const sectionLines = getHeadingContentLines(
            lines,
            heading,
            sectionEnd,
            nextHeading
        );
        const questionIndex = getQuestionBoundaryIndex(sectionLines);
        const passageLines = (
            questionIndex < 0
                ? sectionLines
                : sectionLines.slice(0, questionIndex)
        );
        const questionsText =
            questionIndex < 0
                ? ""
                : sectionLines.slice(questionIndex).join("\n").trim();
        const { title, bodyText } = extractTitleAndBody(
            passageLines,
            heading
        );
        const firstQuestionLine =
            questionIndex < 0 ? "" : sectionLines[questionIndex].trim();

        return {
            number: heading.number,
            title,
            bodyText,
            questionsText,
            blocks: splitQuestionBlocks(questionsText),
            firstQuestionLine,
            headingLineIndex: heading.lineIndex
        };
    });
    const passages = [];
    const mergedSections = [];
    const appendSection = (target, source, prepend = false) => {
        const sourceBody = source.bodyText || "";
        const targetBody = target.bodyText || "";
        target.title = target.title || source.title;
        target.bodyText = prepend
            ? [sourceBody, targetBody].filter(Boolean).join("\n\n")
            : [targetBody, sourceBody].filter(Boolean).join("\n\n");
        target.questionsText = [target.questionsText, source.questionsText]
            .filter(Boolean)
            .join("\n");
        target.blocks = [...target.blocks, ...source.blocks];
    };

    sections.forEach((section) => {
        const previous = passages[passages.length - 1];
        if (previous && previous.number === section.number) {
            appendSection(previous, section);
            mergedSections.push(
                `Repeated Passage ${section.number} heading at line ${section.headingLineIndex + 1} continues the same numbered passage.`
            );
            return;
        }
        passages.push(section);
    });

    const warnings = mergedSections.length
        ? [`Merged sections: ${mergedSections.join(" ")}`]
        : [];
    if (passages.length < 3) {
        warnings.push(`Faqat ${passages.length} ta passage topildi`);
    }

    return {
        passages,
        answerKeyText:
            answerKeyIndex < 0 ? "" : lines.slice(answerKeyIndex).join("\n").trim(),
        warnings,
        headingsFound: headings.map(({ number, line, lineIndex, markerOffset }) => ({
            number,
            line: line.slice(0, 200),
            charPos:
                lines.slice(0, lineIndex).reduce((total, item) => total + item.length + 1, 0) +
                markerOffset
        })),
        mergedSections
    };
};

const buildQuestionRangeSplit = (
    lines,
    ranges,
    headings,
    sourceEnd,
    answerKeyIndex
) => {
    const passageNumbers = new Set(headings.map(({ number }) => number));
    const headingsAreOrdered = headings.every(
        (heading, index) =>
            index === 0 || heading.number >= headings[index - 1].number
    );
    if (
        !headingsAreOrdered ||
        [1, 2, 3].some((number) => !passageNumbers.has(number)) ||
        [...passageNumbers].some((number) => number < 1 || number > 3)
    ) {
        return null;
    }

    const range14 = ranges.find((range) => range.start === 14);
    const range27 = ranges.find((range) => range.start === 27);
    if (!range14 || !range27) return null;

    const range1 = ranges.find((range) => range.start === 1);
    const firstHeadingCandidates = headings.filter(
        (heading) => heading.number === 1
    );
    const firstHeading =
        [...firstHeadingCandidates].reverse().find((heading) => heading.title) ||
        firstHeadingCandidates[0];
    const firstQuestionIndex = firstHeading
        ? getQuestionBoundaryIndex(
            getHeadingContentLines(lines, firstHeading, range14.index)
        )
        : -1;
    const firstRangeIndex =
        range1?.index ??
        (firstHeading && firstQuestionIndex >= 0
            ? firstQuestionIndex + firstHeading.lineIndex + 1
            : firstHeading
                ? range14.index
                : 0);
    const firstRange = range1 || {
        start: 1,
        end: 13,
        index: Math.max(0, firstRangeIndex)
    };
    const orderedRanges = [firstRange, range14, range27];
    const blockEnds = orderedRanges.map((range, index) =>
        findQuestionBlockEnd(
            lines,
            range,
            orderedRanges[index + 1]?.index ?? sourceEnd
        )
    );

    const bodyStarts = [
        firstHeading
            ? firstHeading.lineIndex + 1
            : 0,
        blockEnds[0],
        blockEnds[1]
    ];
    const bodyEnds = [firstRange.index, range14.index, range27.index];
    const sectionHeadings = [
        firstHeading,
        [...headings].reverse().find(
            (heading) =>
                heading.number === 2 &&
                heading.lineIndex >= bodyStarts[1] &&
                heading.lineIndex < range14.index &&
                heading.title
        ) ||
            headings.find(
                (heading) =>
                    heading.number === 2 &&
                    heading.lineIndex >= bodyStarts[1] &&
                    heading.lineIndex < range14.index
            ),
        [...headings].reverse().find(
            (heading) =>
                heading.number === 3 &&
                heading.lineIndex >= bodyStarts[2] &&
                heading.lineIndex < range27.index &&
                heading.title
        ) ||
            headings.find(
                (heading) =>
                    heading.number === 3 &&
                    heading.lineIndex >= bodyStarts[2] &&
                    heading.lineIndex < range27.index
            )
    ];

    const passages = orderedRanges.map((range, index) => {
        const heading = sectionHeadings[index];
        const bodyLines = heading
            ? [
                ...(index === 0
                    ? lines.slice(0, heading.lineIndex).filter(
                        (line) => !isReadingHeadingLine(line)
                    )
                    : []),
                ...getHeadingContentLines(
                    lines,
                    heading,
                    bodyEnds[index],
                    sectionHeadings[index + 1]
                )
            ]
            : lines.slice(bodyStarts[index], bodyEnds[index]);
        const body = extractTitleAndBody(
            bodyLines.filter((line) => !isReadingHeadingLine(line)),
            heading
        );
        const questionEnd =
            index === 2 ? sourceEnd : blockEnds[index];
        const questionsText = lines
            .slice(range.index, questionEnd)
            .filter((line) => !isReadingHeadingLine(line))
            .join("\n")
            .trim();
        return {
            number: index + 1,
            title: body.title,
            bodyText: body.bodyText,
            questionsText,
            blocks: splitQuestionBlocks(questionsText),
            firstQuestionLine: range.line || lines[range.index]?.trim() || ""
        };
    });
    if (passages.some((passage) => !passage.blocks.length)) return null;

    const mergedSections = [
        ...headings
        .filter(
            (heading, index) =>
                headings.some(
                    (candidate, candidateIndex) =>
                        candidate.number === heading.number &&
                        candidateIndex < index
                )
        )
        .map(({ number, line, lineIndex }) =>
            `Repeated heading "${line}" at line ${lineIndex + 1} was merged into Passage ${number}.`
        ),
        ...headings
            .filter(({ number }) => number > 3)
            .map(({ number, line, lineIndex }) =>
                `Passage heading "${line}" at line ${lineIndex + 1} was merged into Passage 3 because its questions fall in the 27-40 range.`
            ),
        ...ranges
            .filter((range) => range.start > 27)
            .map(
                (range) =>
                    `Question range ${range.start}-${range.end} was merged into Passage 3 because it follows the 27-40 passage range.`
            )
    ];
    return {
        passages,
        answerKeyText:
            answerKeyIndex < 0 ? "" : lines.slice(answerKeyIndex).join("\n").trim(),
        warnings: [
            ...(mergedSections.length ? [`Merged sections: ${mergedSections.join(" ")}`] : []),
            ...(new Set(headings.map(({ number }) => number)).size >= 3
                ? []
                : ["Passage sarlavhalari topilmadi, savol diapazonlari bo'yicha bo'lindi"])
        ],
        headingsFound: headings.map(({ number, line, lineIndex, markerOffset }) => ({
            number,
            line: line.slice(0, 200),
            charPos:
                lines.slice(0, lineIndex).reduce((total, item) => total + item.length + 1, 0) +
                markerOffset
        })),
        mergedSections
    };
};

const buildPassageFirstSplit = (
    lines,
    headings,
    ranges,
    sourceEnd,
    answerKeyIndex
) => {
    const split = buildHeadingSplit(lines, headings, sourceEnd, answerKeyIndex);
    ranges.forEach((range, index) => {
        const passageNumber =
            range.start <= 13 ? 1 : range.start <= 26 ? 2 : 3;
        const passage = split.passages.find(
            (section) => section.number === passageNumber
        );
        if (!passage) return;
        const questionText = lines
            .slice(range.index, ranges[index + 1]?.index ?? sourceEnd)
            .filter((line) => !isReadingHeadingLine(line))
            .join("\n")
            .trim();
        if (!questionText) return;
        passage.questionsText = [passage.questionsText, questionText]
            .filter(Boolean)
            .join("\n");
        passage.blocks.push(...splitQuestionBlocks(questionText));
    });
    return split;
};

const splitReadingText = (text) => {
    const lines = normalizeLines(text);
    const answerKeyIndex = findAnswerKeyIndex(lines);
    const sourceEnd = answerKeyIndex < 0 ? lines.length : answerKeyIndex;
    const headings = getReadingHeadings(lines, sourceEnd);
    const questionRanges = findQuestionRanges(lines, sourceEnd);

    const passageNumbers = new Set(headings.map(({ number }) => number));
    if (
        !headings.length ||
        [...passageNumbers].some((number) => number < 1 || number > 3) ||
        questionRanges.some((range) => {
            const number = range.start <= 13 ? 1 : range.start <= 26 ? 2 : 3;
            return !passageNumbers.has(number);
        })
    ) {
        return null;
    }
    if (headings.length >= 3) {
        if (
            questionRanges.length &&
            headings.every(
                (heading) => heading.lineIndex < questionRanges[0].index
            )
        ) {
            return buildPassageFirstSplit(
                lines,
                headings,
                questionRanges,
                sourceEnd,
                answerKeyIndex
            );
        }
        const rangeSplit = buildQuestionRangeSplit(
            lines,
            questionRanges,
            headings,
            sourceEnd,
            answerKeyIndex
        );
        if (rangeSplit) return rangeSplit;
        const headingSplit = buildHeadingSplit(
            lines,
            headings,
            sourceEnd,
            answerKeyIndex
        );
        return headingSplit.passages.length ? headingSplit : null;
    }
    const headingSplit = buildHeadingSplit(
        lines,
        headings,
        sourceEnd,
        answerKeyIndex
    );
    return headingSplit.passages.length ? headingSplit : null;
};

const splitListeningText = (text) => {
    const lines = normalizeLines(text);
    const answerKeyIndex = findAnswerKeyIndex(lines);
    const sourceEnd = answerKeyIndex < 0 ? lines.length : answerKeyIndex;
    const ranges = findQuestionRanges(lines, sourceEnd);
    const headings = [];

    lines.slice(0, sourceEnd).forEach((line, index) => {
        const match = line.match(LISTENING_HEADING);
        if (match) {
            headings.push({
                number: Number(match[2]),
                title: line.trim(),
                index
            });
        }
    });

    if (headings.length < 2) {
        const listeningStarts = [1, 11, 21, 31]
            .map((start) => ranges.find((range) => range.start === start))
            .filter(Boolean);
        if (listeningStarts.length !== 4) return null;
        const parts = listeningStarts.map((range, index) => {
            const partLines = lines.slice(
                range.index,
                listeningStarts[index + 1]?.index ?? sourceEnd
            );
            const transcriptIndex = partLines.findIndex((line) =>
                /^\s*(?:TRANSCRIPT|SCRIPT)\b\s*:?\s*/i.test(line)
            );
            const questionLines =
                transcriptIndex < 0
                    ? partLines
                    : partLines.slice(0, transcriptIndex);
            const marker = partLines[transcriptIndex]?.match(
                /^\s*(?:TRANSCRIPT|SCRIPT)\b\s*:?\s*(.*)$/i
            );
            const transcript =
                transcriptIndex < 0
                    ? null
                    : unwrapHardWrappedText(
                        [marker?.[1], ...partLines.slice(transcriptIndex + 1)]
                            .filter(Boolean)
                            .join("\n")
                    );
            return {
                number: index + 1,
                title: `PART ${index + 1}`,
                text: unwrapHardWrappedText(questionLines.join("\n")),
                blocks: splitQuestionBlocks(questionLines.join("\n")),
                transcript
            };
        });
        return {
            parts,
            answerKeyText:
                answerKeyIndex < 0 ? "" : lines.slice(answerKeyIndex).join("\n").trim(),
            headingsFound: [],
            mergedSections: [],
            warnings: [
                "Listening sarlavhalari topilmadi, savol diapazonlari bo'yicha bo'lindi"
            ]
        };
    }

    return {
        parts: headings.map((heading, index) => {
            const partLines = lines.slice(
                heading.index + 1,
                headings[index + 1]?.index ?? sourceEnd
            );
            const transcriptIndex = partLines.findIndex((line) =>
                /^\s*(?:TRANSCRIPT|SCRIPT)\b\s*:?\s*/i.test(line)
            );
            if (transcriptIndex < 0) {
                return {
                    number: heading.number,
                    title: heading.title,
                    text: partLines.join("\n").trim(),
                    blocks: splitQuestionBlocks(partLines.join("\n")),
                    transcript: null
                };
            }

            const marker = partLines[transcriptIndex].match(
                /^\s*(?:TRANSCRIPT|SCRIPT)\b\s*:?\s*(.*)$/i
            );
            return {
                number: heading.number,
                title: heading.title,
                text: partLines.slice(0, transcriptIndex).join("\n").trim(),
                blocks: splitQuestionBlocks(
                    partLines.slice(0, transcriptIndex).join("\n")
                ),
                transcript: unwrapHardWrappedText(
                    [marker?.[1], ...partLines.slice(transcriptIndex + 1)]
                        .filter(Boolean)
                        .join("\n")
                )
            };
        }),
        answerKeyText:
            answerKeyIndex < 0 ? "" : lines.slice(answerKeyIndex).join("\n").trim(),
        headingsFound: headings.map(({ number, title, index }) => ({
            number,
            line: title.slice(0, 200),
            charPos:
                lines.slice(0, index).reduce((total, item) => total + item.length + 1, 0)
        }))
    };
};

module.exports = {
    countReadingPassageHeadings,
    getReadingHeadings: (text) => {
        const lines = normalizeLines(text);
        const answerKeyIndex = findAnswerKeyIndex(lines);
        return getReadingHeadings(
            lines,
            answerKeyIndex < 0 ? lines.length : answerKeyIndex
        ).map(({ number, line, lineIndex, markerOffset }) => ({
            number,
            line: line.slice(0, 200),
            charPos:
                lines.slice(0, lineIndex).reduce((total, item) => total + item.length + 1, 0) +
                markerOffset
        }));
    },
    normalizeSourceText,
    splitListeningText,
    splitQuestionBlocks,
    splitReadingText,
    unwrapHardWrappedText
};
