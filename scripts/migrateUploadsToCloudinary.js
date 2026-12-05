/**
 * Moves media referenced as /uploads/<file> from the local disk to Cloudinary
 * and rewrites the matching Reading/Listening documents.
 *
 * Usage:
 *   node scripts/migrateUploadsToCloudinary.js           # dry run, no writes
 *   node scripts/migrateUploadsToCloudinary.js --apply   # upload + update DB
 *
 * Requires MONGO_URI and the CLOUDINARY_* variables to be set.
 */
require("dotenv").config();

const fs = require("fs");
const path = require("path");
const mongoose = require("mongoose");
const cloudinary = require("../config/cloudinary");
const Test = require("../models/Test");
const Listening = require("../models/Testl");
const { canUseCloudinary } = require("../utils/mediaStorage");

const APPLY = process.argv.includes("--apply");
const uploadsDir = path.join(__dirname, "..", "uploads");
const AUDIO_EXTENSIONS = new Set([".mp3", ".m4a", ".wav", ".aac", ".ogg"]);

const fail = (message) => {
    console.error(`❌ ${message}`);
    process.exit(1);
};

const getLocalFileName = (value) => {
    if (!value) return null;
    try {
        const pathname = decodeURIComponent(
            new URL(value, "http://bandup.invalid").pathname
        );
        const prefix = "/uploads/";
        if (!pathname.startsWith(prefix)) return null;
        const fileName = pathname.slice(prefix.length);
        if (!fileName || path.basename(fileName) !== fileName) return null;
        return fileName;
    } catch {
        return null;
    }
};

const getResourceType = (fileName) =>
    AUDIO_EXTENSIONS.has(path.extname(fileName).toLowerCase())
        ? "video"
        : "image";

const getFolder = (resourceType) =>
    resourceType === "video"
        ? process.env.CLOUDINARY_AUDIO_FOLDER || "ielts/listening/audio"
        : process.env.CLOUDINARY_IMAGE_FOLDER || "ielts/imported/images";

const collectReferences = (test) => {
    const references = [];
    (test.passages || []).forEach((passage) => {
        references.push({
            fileName: getLocalFileName(passage.imagePath),
            apply: (media) => {
                passage.imagePath = null;
                passage.imageUrl = media.url;
                passage.imagePublicId = media.publicId;
            }
        });
    });
    return references;
};

const collectListeningReferences = (listening) => {
    const references = [
        {
            fileName:
                getLocalFileName(listening.audioPath) ||
                getLocalFileName(listening.audioUrl),
            apply: (media) => {
                listening.audioPath = null;
                listening.audioUrl = media.url;
                listening.audioPublicId = media.publicId;
            }
        },
        {
            fileName:
                getLocalFileName(listening.imagePath) ||
                getLocalFileName(listening.imageUrl),
            apply: (media) => {
                listening.imagePath = null;
                listening.imageUrl = media.url;
                listening.imagePublicId = media.publicId;
            }
        }
    ];
    (listening.parts || []).forEach((part) => {
        references.push({
            fileName:
                getLocalFileName(part.audioPath) ||
                getLocalFileName(part.audioUrl),
            apply: (media) => {
                part.audioPath = null;
                part.audioUrl = media.url;
                part.audioPublicId = media.publicId;
            }
        });
        references.push({
            fileName:
                getLocalFileName(part.imagePath) ||
                getLocalFileName(part.imageUrl),
            apply: (media) => {
                part.imagePath = null;
                part.imageUrl = media.url;
                part.imagePublicId = media.publicId;
            }
        });
    });
    return references;
};

const uploadFile = async (fileName) => {
    const resourceType = getResourceType(fileName);
    const result = await cloudinary.uploader.upload(
        path.join(uploadsDir, fileName),
        { folder: getFolder(resourceType), resource_type: resourceType }
    );
    return { url: result.secure_url, publicId: result.public_id };
};

const migrateDocument = async (document, references, cache) => {
    let changed = false;

    for (const reference of references) {
        if (!reference.fileName) continue;

        const localPath = path.join(uploadsDir, reference.fileName);
        if (!fs.existsSync(localPath)) {
            console.warn(`  ⚠️  missing local file: ${reference.fileName}`);
            continue;
        }

        let media = cache.get(reference.fileName);
        if (!media) {
            console.log(
                `  ⬆️  uploading ${reference.fileName} (${getResourceType(reference.fileName)})`
            );
            media = APPLY
                ? await uploadFile(reference.fileName)
                : { url: `cloudinary://${reference.fileName}`, publicId: "dry-run" };
            cache.set(reference.fileName, media);
        }

        reference.apply(media);
        changed = true;
    }

    if (changed && APPLY) await document.save();
    return changed;
};

const main = async () => {
    if (!canUseCloudinary()) {
        fail("Cloudinary is not configured. Set CLOUDINARY_CLOUD_NAME, CLOUDINARY_API_KEY and CLOUDINARY_API_SECRET.");
    }
    if (!process.env.MONGO_URI) {
        fail("MONGO_URI is not set.");
    }
    if (!fs.existsSync(uploadsDir)) {
        fail(`No local uploads folder found at ${uploadsDir}.`);
    }

    await mongoose.connect(process.env.MONGO_URI, {
        serverSelectionTimeoutMS: 10000
    });

    const cache = new Map();
    let migrated = 0;

    const tests = await Test.find();
    for (const test of tests) {
        const changed = await migrateDocument(
            test,
            collectReferences(test),
            cache
        );
        if (changed) {
            migrated += 1;
            console.log(`Reading test ${test._id} ${APPLY ? "updated" : "would be updated"}`);
        }
    }

    const listeningTests = await Listening.find();
    for (const listening of listeningTests) {
        const changed = await migrateDocument(
            listening,
            collectListeningReferences(listening),
            cache
        );
        if (changed) {
            migrated += 1;
            console.log(
                `Listening test ${listening._id} ${APPLY ? "updated" : "would be updated"}`
            );
        }
    }

    console.log(
        `\n${APPLY ? "Migrated" : "Would migrate"} ${cache.size} file(s) across ${migrated} document(s).`
    );
    if (!APPLY) console.log("Re-run with --apply to upload and save.");
};

main()
    .catch((error) => {
        console.error("❌ Migration failed:", error.message);
        process.exitCode = 1;
    })
    .finally(() => mongoose.disconnect());
