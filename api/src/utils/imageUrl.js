const config = require('../config');

const UPLOADED_IMAGE_PATH = /^\/images\/\d+\/(?:icon-)?[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\.(?:jpg|png|gif|webp)$/;

function isUploadedImageUrl(url) {
    const baseUrl = config.storage?.publicUrl;
    return baseUrl != null && url.startsWith(baseUrl) && UPLOADED_IMAGE_PATH.test(url.slice(baseUrl.length));
}

function isUploadedIconUrl(url) {
    return isUploadedImageUrl(url) && url.includes('/icon-');
}

function uploadedImageOrNull(url) {
    return url != null && isUploadedImageUrl(url) ? url : null;
}

module.exports = { isUploadedImageUrl, isUploadedIconUrl, uploadedImageOrNull };
