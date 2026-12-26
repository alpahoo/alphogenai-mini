"""Model Jutsu - character swap for MiniMax H3 in ComfyUI (Model Chief)."""
from .nodes import NODES

NODE_CLASS_MAPPINGS = {n.GET_SCHEMA().node_id: n for n in NODES}
NODE_DISPLAY_NAME_MAPPINGS = {n.GET_SCHEMA().node_id: n.GET_SCHEMA().display_name for n in NODES}
WEB_DIRECTORY = "./web/js"

__all__ = ["NODE_CLASS_MAPPINGS", "NODE_DISPLAY_NAME_MAPPINGS", "WEB_DIRECTORY"]
