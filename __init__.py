"""
ComfyUI Image Folder Picker

Browse a folder of images and select one from a thumbnail gallery directly in the node UI.
"""

from typing_extensions import override
from comfy_api.latest import ComfyExtension, io

from .image_folder_picker import ImageFolderPicker
from .png_prompt_extractor import PNGPromptExtractor
from .get_tab_output import GetTabOutput
from .expand_all_tabs import ExpandAllTabs
from .server_routes import register_routes

register_routes()


class ImageFolderPickerExtension(ComfyExtension):
    @override
    async def get_node_list(self) -> list[type[io.ComfyNode]]:
        return [ImageFolderPicker, PNGPromptExtractor, GetTabOutput, ExpandAllTabs]


async def comfy_entrypoint() -> ImageFolderPickerExtension:
    return ImageFolderPickerExtension()


WEB_DIRECTORY = "./web/js"

__all__ = ["comfy_entrypoint", "WEB_DIRECTORY"]
