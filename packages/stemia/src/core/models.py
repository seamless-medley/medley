import shutil
from dataclasses import dataclass, field
from websockets import ServerProtocol

@dataclass
class Job:
    job_id: str
    track_id: str
    input_path: str
    output_dir: str
    # Every job works in its own directory, the input is uploaded into it and the output is made there
    temp_dir: str
    ws: ServerProtocol = field(default=None, repr=False)
    priority: str = "normal"
    cancelled: bool = False

    def cleanup_temp(self) -> None:
        shutil.rmtree(self.temp_dir, ignore_errors=True)


@dataclass
class MeasureTask:
    job: Job
    input_path: str
    stem_path: str
    orig: object
    no_vocals: object
    sr: int
