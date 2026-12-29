"""Run one isolated generator worker with a call ID that is known, and cancellable, before its first frame.

Checked on Modal 1.6.3 with modal_app.modeljutsu_delivery_probe:
- closing a public remote_gen() stream does NOT stop a worker that has not answered yet;
- the SDK submission RPC and its decoder must run on the SDK's own event loop, otherwise they hang.
This private adapter is therefore version-locked and runs both on that loop.
"""
import asyncio
import time

from modal_app.comfy.transfer import receive_output

SDK_VERSION = "1.6.3"


class StreamError(RuntimeError):
    """Only fixed, non-sensitive codes may reach the run record."""

    def __init__(self, code: str):
        self.code = code
        super().__init__(code)


def open_stream(function):
    """Return (submit, frames): submit(args) gives the call ID, frames() yields the worker's frames."""
    import modal
    if modal.__version__ != SDK_VERSION:
        raise StreamError("GPU_SDK_UNSUPPORTED")
    from modal._utils.async_utils import synchronizer
    from modal_proto import api_pb2
    box = {}

    async def _submit(raw_function, args):
        invocation = await raw_function._call_function_nowait(
            args, {}, api_pb2.FUNCTION_CALL_INVOCATION_TYPE_SYNC_LEGACY)
        box["invocation"] = invocation
        return invocation.function_call_id

    async def _frames():
        async for frame in box["invocation"].run_generator():
            yield frame

    submit = synchronizer.create_blocking(_submit, "submit", __name__)
    frames = synchronizer.create_blocking(_frames, "frames", __name__)

    async def submit_call(args):
        await function.hydrate.aio()
        return await submit.aio(function, args)

    return submit_call, frames.aio


async def cancel_call(call_id: str):
    import modal
    await modal.FunctionCall.from_id(call_id).cancel.aio(terminate_containers=True)


async def collect_stream(function, job, save_call_id, start_window: float, total_timeout: float, on_progress=None):
    """Submit once (never retried), wait for a bounded start, receive the output, always stop the worker."""
    loop = asyncio.get_running_loop()
    started_at = loop.time()
    start_before = time.time() + start_window
    submit, frames = open_stream(function)
    call_id = stream = None
    started = False
    try:
        try:
            async with asyncio.timeout(30):
                call_id = await submit((job, start_before))
        except Exception:
            raise StreamError("GPU_SUBMISSION_FAILED") from None  # Unacknowledged: not safe to retry.
        save_call_id(call_id)
        stream = frames()
        try:
            async with asyncio.timeout(max(0, total_timeout - (loop.time() - started_at))):
                async with asyncio.timeout(max(0, start_window - (loop.time() - started_at))):
                    header = await anext(stream)
                if not isinstance(header, dict) or header.get("call_id") != call_id:
                    raise ValueError("INVALID_EXECUTOR_HANDLE")
                started = True
                return await receive_output(stream, on_progress)
        except TimeoutError as error:
            if str(error) == "EXECUTOR_START_EXPIRED":
                started = False
            raise StreamError("GPU_EXECUTION_TIMEOUT" if started else "GPU_START_TIMEOUT") from None
    finally:
        if call_id is not None:
            try:
                async with asyncio.timeout(20):
                    await cancel_call(call_id)
            except Exception:
                raise StreamError("GPU_CANCELLATION_FAILED") from None
            finally:
                if stream is not None:
                    try:
                        async with asyncio.timeout(5):
                            await stream.aclose()
                    except Exception:
                        print("comfy_stream_close_failed")
