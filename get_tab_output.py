"""
Get Tab Output Node for ComfyUI
Extracts a specific tab's output from ImageFolderPicker list outputs
"""

import torch
from comfy_api.latest import io


class GetTabOutput(io.ComfyNode):
    @classmethod
    def define_schema(cls):
        return io.Schema(
            node_id="GetTabOutput",
            display_name="Get Tab Output 🔢",
            category="image/Folder Picker",
            description="Extract a specific tab's output from ImageFolderPicker. Select tab number (1-5) to get the corresponding image, mask, and filepath.",
            is_input_list=True,
            inputs=[
                io.Image.Input("images"),
                io.Int.Input("tab_number", default=1, min=1, max=5, step=1),
                io.Mask.Input("masks", optional=True),
                io.String.Input("filepaths", optional=True, force_input=True),
            ],
            outputs=[
                io.Image.Output(display_name="image"),
                io.Mask.Output(display_name="mask"),
                io.String.Output(display_name="filepath"),
            ],
        )

    @classmethod
    def execute(cls, images, tab_number, masks=None, filepaths=None) -> io.NodeOutput:
        # is_input_list wraps every input in a list
        idx = max(1, min(5, tab_number[0])) - 1
        image = images[idx] if len(images) > idx else torch.zeros((1, 64, 64, 3), dtype=torch.float32)
        mask = masks[idx] if masks and len(masks) > idx else torch.zeros((1, 64, 64), dtype=torch.float32)
        filepath = filepaths[idx] if filepaths and len(filepaths) > idx else ""
        return io.NodeOutput(image, mask, filepath)
