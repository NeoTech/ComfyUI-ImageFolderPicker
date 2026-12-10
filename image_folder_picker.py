"""
Image Folder Picker Node for ComfyUI
Allows browsing a folder and selecting an image from thumbnails
Supports 5 tabs for loading 5 different images
"""

import os
import json
import torch
import numpy as np
from PIL import Image, ImageOps, ImageSequence
from comfy_api.latest import io


TABS = range(1, 6)


class ImageFolderPicker(io.ComfyNode):
    """
    A ComfyUI node that displays images from folders as selectable thumbnails.
    Has 5 tabs, each outputting a separate image.
    """
    
    @classmethod
    def define_schema(cls):
        inputs = [io.String.Input(f"folder{i}_input", optional=True, force_input=True) for i in TABS]
        # JSON {"folders": [...], "selected": [...], "overrides": [...]} owned by the gallery widget
        inputs.append(io.String.Input("gallery_state", default="{}", optional=True, socketless=True))
        return io.Schema(
            node_id="ImageFolderPicker",
            display_name="Image Folder Picker 📁",
            category="image/Folder Picker",
            description="Browse folders and pick images from thumbnails. Has 5 tabs, outputting lists of images, masks, and filepaths. Use GetTabOutput node to extract individual tabs.",
            inputs=inputs,
            outputs=[
                io.Image.Output(display_name="images", is_output_list=True),
                io.Mask.Output(display_name="masks", is_output_list=True),
                io.String.Output(display_name="filepaths", is_output_list=True),
            ],
        )

    @staticmethod
    def _tabs(kw):
        """Return (folders, selected) per tab: override > connected input > typed path."""
        try:
            state = json.loads(kw.get("gallery_state") or "{}")
        except ValueError:
            state = {}
        def field(name, i):
            values = state.get(name) or []
            return values[i - 1] if i <= len(values) and values[i - 1] else ""
        folders = [field("overrides", i) or kw.get(f"folder{i}_input") or field("folders", i) for i in TABS]
        return folders, [field("selected", i) for i in TABS]

    @staticmethod
    def load_image(folder, selected_image):
        """Load a single image and return (image_tensor, mask_tensor) tuple.
        
        - image_tensor: (1, H, W, 3) RGB float32
        - mask_tensor: (1, H, W) float32, inverted alpha (1.0=transparent/masked)
        """
        if not selected_image or not folder:
            # Return placeholder image and mask
            return (
                torch.zeros((1, 64, 64, 3), dtype=torch.float32),
                torch.zeros((1, 64, 64), dtype=torch.float32)
            )
        
        image_path = os.path.join(folder, selected_image)
        
        if not os.path.exists(image_path):
            return (
                torch.zeros((1, 64, 64, 3), dtype=torch.float32),
                torch.zeros((1, 64, 64), dtype=torch.float32)
            )
        
        try:
            img = Image.open(image_path)
            
            # For animated images (GIF), just use first frame
            if hasattr(img, 'n_frames') and img.n_frames > 1:
                img.seek(0)
            
            # Apply EXIF orientation
            img = ImageOps.exif_transpose(img)
            
            # Extract alpha channel before converting to RGB
            has_alpha = 'A' in img.getbands()
            if has_alpha:
                alpha_np = np.array(img.getchannel('A')).astype(np.float32) / 255.0
                # Invert alpha: ComfyUI mask convention is 1.0=transparent/masked
                mask = 1.0 - torch.from_numpy(alpha_np)
            elif img.mode == 'P' and 'transparency' in img.info:
                # Handle palette images with transparency
                alpha_np = np.array(img.convert('RGBA').getchannel('A')).astype(np.float32) / 255.0
                mask = 1.0 - torch.from_numpy(alpha_np)
            else:
                # No alpha channel - will create zero mask after we know dimensions
                mask = None
            
            # Convert to RGB for image output
            if img.mode != 'RGB':
                img = img.convert('RGB')
            
            image_np = np.array(img).astype(np.float32) / 255.0
            image_tensor = torch.from_numpy(image_np).unsqueeze(0)  # (1, H, W, 3)
            
            # Create fallback mask with same dimensions if no alpha
            if mask is None:
                h, w = image_np.shape[:2]
                mask = torch.zeros((h, w), dtype=torch.float32)
            
            # Add batch dimension to mask
            mask_tensor = mask.unsqueeze(0)  # (1, H, W)
            
            return (image_tensor, mask_tensor)
            
        except Exception as e:
            print(f"[ImageFolderPicker] Error loading {image_path}: {e}")
            return (
                torch.zeros((1, 64, 64, 3), dtype=torch.float32),
                torch.zeros((1, 64, 64), dtype=torch.float32)
            )
    
    @classmethod
    def execute(cls, **kw) -> io.NodeOutput:
        folders, selected = cls._tabs(kw)
        loaded = [cls.load_image(f, sel) for f, sel in zip(folders, selected)]
        images = [img for img, _ in loaded]
        masks = [mask for _, mask in loaded]
        filepaths = [os.path.join(f, sel) if f and sel else "" for f, sel in zip(folders, selected)]
        return io.NodeOutput(images, masks, filepaths)

    @classmethod
    def fingerprint_inputs(cls, **kw):
        parts = []
        for folder, sel in zip(*cls._tabs(kw)):
            if sel and folder:
                path = os.path.join(folder, sel)
                if os.path.exists(path):
                    stat = os.stat(path)
                    parts.append(f"{path}_{stat.st_mtime}_{stat.st_size}")
        return "_".join(parts) if parts else float("NaN")

    @classmethod
    def validate_inputs(cls, **kw):
        # Missing images yield blank tensors, so paths may be temporarily invalid
        return True
