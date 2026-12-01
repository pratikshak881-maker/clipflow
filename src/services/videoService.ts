
import ffmpeg from "fluent-ffmpeg";
import path from "path";

export function getVideoInfo(filename: string): Promise<any> {
  const videoPath = path.resolve("uploads", filename);

  return new Promise((resolve, reject) => {
    ffmpeg.ffprobe(videoPath, (error, metadata) => {
      if (error) {
        reject(error);
        return;
      }

      resolve({
        filename,
        duration: metadata.format.duration,
        size: metadata.format.size,
        format: metadata.format.format_name,
        video: metadata.streams.find(
          (stream) => stream.codec_type === "video"
        ),
      });
    });
  });
}

export function generateThumbnail(filename: string): Promise<string> {
  const videoPath = path.resolve("uploads", filename);
  const thumbnailFolder = path.resolve("thumbnails");

  return new Promise((resolve, reject) => {
    ffmpeg(videoPath)
      .screenshots({
        timestamps: ["00:00:02"],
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

