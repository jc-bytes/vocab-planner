import { imageDB } from '../../db.js';
import { compressImageToWebp } from '../../imageUtils.js';
import { hasWordHuntImagePath } from '../../services/wordHuntQuality.js';

export const illustrationImageMethods = {
async refreshImageStatus() {
        for (const word of this.words) {
            const entry = this.getEntry(word.word);
            const blob = await imageDB.getDrawing(this.vocabName, word.word, { ownerUserId: this.ownerUserId });
            if (blob) {
                entry.hasImage = true;
                if (entry.pendingImageUpload) {
                    await this.retryImageUpload(word.word, blob);
                }
                continue;
            }

            if (!entry.pendingImageUpload && entry.imagePath && this.loadRemoteImage) {
                try {
                    const remoteBlob = await this.loadRemoteImage(entry.imagePath);
                    if (remoteBlob) {
                        await imageDB.saveDrawing(this.vocabName, word.word, remoteBlob, { ownerUserId: this.ownerUserId });
                        entry.hasImage = true;
                        entry.pendingImageUpload = false;
                    }
                } catch (error) {
                    console.warn('Could not restore Word Hunt image from Storage:', error);
                }
            }
        }

        this.persistLocalEntries();
    },

async processAndSaveImage(file) {
        const word = this.getCurrentWord()?.word;
        if (!word || this.imageChanges.has(word)) return;

        this.imageChanges.add(word);
        try {
            const imageData = await compressImageToWebp(file);
            const now = new Date().toISOString();
            await imageDB.saveDrawing(this.vocabName, word, imageData.blob, { ownerUserId: this.ownerUserId });
            Object.assign(this.getEntry(word), {
                hasImage: true,
                imageSizeBytes: imageData.sizeBytes,
                imageWidth: imageData.width,
                imageHeight: imageData.height,
                imageUpdatedAt: now,
                updatedAt: now,
                pendingImageUpload: Boolean(this.uploadImage)
            });
            // Persist the pending state before the request so reloading during
            // the upload still leaves a retryable image on this device.
            this.saveEntry(word);
            if (word === this.getCurrentWord()?.word) {
                this.displayImage(imageData.blob);
                this.updateLiveStatus();
            }
            await this.uploadStoredImage(word, imageData.blob);
        } catch (error) {
            console.error('Error processing image:', error);
            alert(error.message || 'Failed to process image.');
        } finally {
            this.imageChanges.delete(word);
            if (word === this.getCurrentWord()?.word) this.updateLiveStatus();
        }
    },

async retryImageUpload(word, storedBlob) {
        if (!word || this.imageChanges.has(word) || !this.getEntry(word).pendingImageUpload) return;
        this.imageChanges.add(word);
        this.updateImageUploadStatus();
        try {
            const blob = storedBlob || await imageDB.getDrawing(this.vocabName, word, { ownerUserId: this.ownerUserId });
            if (blob) {
                await this.uploadStoredImage(word, blob);
            } else if (word === this.getCurrentWord()?.word) {
                this.toggleImageInput(true);
                this.showImageInputFeedback('Choose the image again to upload it.');
            }
        } catch (error) {
            console.warn('Could not read the saved Word Hunt image:', error);
            if (word === this.getCurrentWord()?.word) {
                this.toggleImageInput(true);
                this.showImageInputFeedback('Could not open the saved image. Choose it again to upload it.');
            }
        } finally {
            this.imageChanges.delete(word);
            if (word === this.getCurrentWord()?.word) this.updateLiveStatus();
        }
    },

async uploadStoredImage(word, blob) {
        if (!this.uploadImage) return;
        const entry = this.getEntry(word);
        try {
            const metadata = await this.uploadImage(word, blob, {
                width: entry.imageWidth,
                height: entry.imageHeight,
                sizeBytes: blob.size
            });
            if (!hasWordHuntImagePath(metadata)) throw new Error('Word Hunt image upload was not confirmed.');
            // Text can be edited while the upload runs. Merge into the latest entry.
            Object.assign(this.getEntry(word), metadata, { pendingImageUpload: false });
            this.saveEntry(word);
        } catch (error) {
            console.warn('Word Hunt image saved locally but not uploaded yet:', error);
        }
    },

async loadImage() {
        const word = this.getCurrentWord()?.word;
        if (!word || !this.previewImage) return;

        const entry = this.getEntry(word);
        const blob = await imageDB.getDrawing(this.vocabName, word, { ownerUserId: this.ownerUserId });
        if (blob) {
            entry.hasImage = true;
            this.displayImage(blob);
            this.updateLiveStatus();
            return;
        }

        if (!entry.pendingImageUpload && entry.imagePath && this.loadRemoteImage) {
            try {
                const remoteBlob = await this.loadRemoteImage(entry.imagePath);
                if (remoteBlob) {
                    await imageDB.saveDrawing(this.vocabName, word, remoteBlob, { ownerUserId: this.ownerUserId });
                    entry.hasImage = true;
                    entry.pendingImageUpload = false;
                    this.displayImage(remoteBlob);
                    this.updateLiveStatus();
                    this.saveEntry(word);
                    return;
                }
            } catch (error) {
                console.warn('Could not load Word Hunt image from Storage:', error);
            }
        }

        this.previewImage.hidden = true;
        this.previewImage.closest('.word-hunt-preview-frame')?.classList.add('hidden');
        if (this.removeImageButton) this.removeImageButton.hidden = true;
        this.updateImagePanelCopy(false);
        this.toggleImageInput(true);
    },

async removeCurrentImage() {
        const word = this.getCurrentWord()?.word;
        if (!word || this.imageChanges.has(word)) return;

        const entry = this.getEntry(word);
        await imageDB.deleteDrawing(this.vocabName, word, { ownerUserId: this.ownerUserId });
        if (this.previewUrl) {
            URL.revokeObjectURL(this.previewUrl);
            this.previewUrl = null;
        }

        entry.hasImage = false;
        entry.imagePath = '';
        entry.imageSizeBytes = null;
        entry.imageWidth = null;
        entry.imageHeight = null;
        entry.imageUpdatedAt = null;
        entry.pendingImageUpload = false;
        entry.updatedAt = new Date().toISOString();

        if (this.previewImage) {
            this.previewImage.removeAttribute('src');
            this.previewImage.hidden = true;
            this.previewImage.closest('.word-hunt-preview-frame')?.classList.add('hidden');
        }
        if (this.removeImageButton) this.removeImageButton.hidden = true;

        this.saveEntry(word);
        this.updateLiveStatus();
        this.updateImagePanelCopy(false);
        this.toggleImageInput(true);
    },

displayImage(blob) {
        if (!this.previewImage) return;
        if (this.previewUrl) URL.revokeObjectURL(this.previewUrl);
        this.previewUrl = URL.createObjectURL(blob);
        this.previewImage.src = this.previewUrl;
        this.previewImage.hidden = false;
        this.previewImage.closest('.word-hunt-preview-frame')?.classList.remove('hidden');
        if (this.removeImageButton) this.removeImageButton.hidden = false;
        this.updateImagePanelCopy(true);
        this.showImageInputFeedback('');
        this.toggleImageInput(false);
    },

updateImagePanelCopy(hasImage) {
        const title = this.container.querySelector('.word-hunt-upload-title');
        if (title) title.textContent = hasImage ? 'Image saved' : 'Add an image';

        const instruction = this.container.querySelector('.word-hunt-upload-area p');
        if (instruction) {
            instruction.textContent = hasImage
                ? 'Paste, drag, or choose a new image to replace it.'
                : 'Paste from clipboard, drag here, or choose a file.';
        }

        const chooseButton = this.container.querySelector('[data-word-hunt-choose-image]');
        if (chooseButton) chooseButton.textContent = hasImage ? 'Replace Image' : 'Choose Image';
    },

toggleImageInput(showInput) {
        const uploadArea = this.container.querySelector('.word-hunt-upload-area');
        if (uploadArea) {
            uploadArea.classList.toggle('hidden', !showInput);
        }

        if (showInput) {
            this.showImageInputFeedback('');
        }
    },

showImageInputFeedback(message) {
        const feedback = this.container.querySelector('.word-hunt-paste-feedback');
        if (!feedback) return;
        feedback.textContent = message;
        feedback.hidden = !message;
    },
};

