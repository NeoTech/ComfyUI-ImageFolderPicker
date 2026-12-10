"""
Expand All Tabs Node for ComfyUI
Expands ImageFolderPicker list outputs into individual outputs for all 5 tabs
"""

import torch
from comfy_api.latest import io

TABS = range(1, 6)


class ExpandAllTabs(io.ComfyNode):
    @classmethod
    def define_schema(cls):
        return io.Schema(
            node_id="ExpandAllTabs",
            display_name="Expand All Tabs 📋",
            category="image/Folder Picker",
            description="Expand ImageFolderPicker list outputs into 15 individual outputs (5 images, 5 masks, 5 filepaths). Provides all tabs at once without needing multiple GetTabOutput nodes.",
            is_input_list=True,
            inputs=[
                io.Image.Input("images"),
                io.Mask.Input("masks", optional=True),
                io.String.Input("filepaths", optional=True, force_input=True),
            ],
            outputs=(
                [io.Image.Output(display_name=f"image{i}") for i in TABS]
                + [io.Mask.Output(display_name=f"mask{i}") for i in TABS]
                + [io.String.Output(display_name=f"filepath{i}") for i in TABS]
            ),
        )

    @classmethod
    def execute(cls, images, masks=None, filepaths=None) -> io.NodeOutput:
        def pick(values, idx, default):
            return values[idx] if values and idx < len(values) else default

        default_image = torch.zeros((1, 64, 64, 3), dtype=torch.float32)
        default_mask = torch.zeros((1, 64, 64), dtype=torch.float32)
        return io.NodeOutput(
            *[pick(images, i, default_image) for i in range(5)],
            *[pick(masks, i, default_mask) for i in range(5)],
            *[pick(filepaths, i, "") for i in range(5)],
        )
