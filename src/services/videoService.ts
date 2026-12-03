
import ffmpeg from "fluent-ffmpeg";
import path from "path";

export interface VideoInfo {
  filename: string;
  duration?: number;
  size?: number;
  format?: string;
  video?: { codec_type?: string | undefined };
}

function getSafeVideoPath(filename: string): string {
  if (
    path.basename(filename) !== filename ||
    !/^[a-zA-Z0-9_-]+\.(mp4|mov|mkv|webm)$/i.test(filename)
  ) {
    throw new Error("Invalid video filename");
  }

  return path.resolve("uploads", filename);
}

export function getVideoInfo(filename: string): Promise<VideoInfo> {
  const videoPath = getSafeVideoPath(filename);

  return new Promise((resolve, reject) => {
    ffmpeg.ffprobe(videoPath, (error, metadata) => {
      if (error) {
        reject(error);
        return;
      }

      const video = metadata.streams.find(
        (stream) => stream.codec_type === "video"
      );

      resolve({
        filename,
        ...(metadata.format.duration !== undefined && {
          duration: metadata.format.duration,
        }),
        ...(metadata.format.size !== undefined && {
          size: metadata.format.size,
        }),
        ...(metadata.format.format_name !== undefined && {
          format: metadata.format.format_name,
        }),
        ...(video && { video }),
      });
    });
  });
}

export function thumbnailTimestamp(durationSeconds: number | undefined): number {
  // A frame must exist at the timestamp; ffmpeg silently writes nothing past the end.
  if (!durationSeconds || !Number.isFinite(durationSeconds) || durationSeconds <= 0) return 0;
  return Math.min(2, Math.round((durationSeconds / 2) * 100) / 100);
}

export async function generateThumbnail(filename: string): Promise<string> {
  const videoPath = getSafeVideoPath(filename);
  const thumbnailFolder = path.resolve("thumbnails");
  const info = await getVideoInfo(filename);
  const timestamp = thumbnailTimestamp(info.duration);

  return new Promise((resolve, reject) => {
    ffmpeg(videoPath)
      .screenshots({
        timestamps: [timestamp],
        filename: `${path.parse(filename).name}.png`,
        folder: thumbnailFolder,
        size: "640x360",
      })
      .on("end", () => {
        resolve(
          path.join(
            "thumbnails",
            `${path.parse(filename).name}.png`
          )
        );
      })
      .on("error", (error) => {
        reject(error);
      });
  });
}

