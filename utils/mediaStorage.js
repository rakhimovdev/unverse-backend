const fs = require("fs");
const cloudinary = require("../config/cloudinary");

const CLOUDINARY_ENV_VARS = [
    "CLOUDINARY_CLOUD_NAME",
    "CLOUDINARY_API_KEY",
    "CLOUDINARY_API_SECRET"
];

const isProduction = () => process.env.NODE_ENV === "production";

const canUseCloudinary = () =>
    CLOUDINARY_ENV_VARS.every((name) => Boolean(process.env[name]));

const createStorageError = () => {
    const error = new Error(
        "Media storage is not configured. Set CLOUDINARY_CLOUD_NAME, CLOUDINARY_API_KEY and CLOUDINARY_API_SECRET."
    );
    error.statusCode = 503;
    return error;
};

const removeTempFile = async (file) => {
    if (!file?.path) return;
    await fs.promises.unlink(file.path).catch((error) => {
        console.warn("Temp upload delete failed:", error.message);
    });
};

/**
 * Uploads a multer file to Cloudinary.
 *
 * Returns null when Cloudinary is not configured outside production so local
 * development can keep using the /uploads fallback. In production a missing
 * configuration is an error: uploaded media must never be kept on local disk.
 */
const uploadMedia = async (file, { folder, resourceType = "image" } = {}) => {
    if (!file) return null;

    if (!canUseCloudinary()) {
        if (isProduction()) throw createStorageError();
        return null;
    }

    const source =
        file.path ||
        (file.buffer
            ? `data:${file.mimetype};base64,${file.buffer.toString("base64")}`
            : null);
    if (!source) return null;

    const result = await cloudinary.uploader.upload(source, {
        folder,
        resource_type: resourceType
    });
    await removeTempFile(file);

    return { url: result.secure_url, publicId: result.public_id };
};

/**
 * Local fallback URL for stored media. Production never returns one because
 * files are not served from the deploy disk.
 */
const localUploadPath = (file) =>
    file && !isProduction() ? `/uploads/${file.filename}` : null;

module.exports = {
    CLOUDINARY_ENV_VARS,
    canUseCloudinary,
    createStorageError,
    isProduction,
    localUploadPath,
    uploadMedia
};
