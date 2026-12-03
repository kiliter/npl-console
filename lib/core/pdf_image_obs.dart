import 'dart:typed_data';
import 'package:image/image.dart' as img;

typedef EncodedObsImage = ({
  Uint8List bytes,
  String format,
  int width,
  int height,
});

/// 按目标文件名后缀将提取的 PNG 转换为待上传 OBS 的图片字节。
/// 目标为 `.jpg`/`.jpeg` 时将透明通道合成为白底并编码为标准 RGB JPEG。
EncodedObsImage encodeImageForObs(Uint8List pngBytes, String objectName) {
  final decoded = img.decodePng(pngBytes);
  if (decoded == null) {
    throw const FormatException('无法解析已提取的图片数据');
  }
  final lower = objectName.trim().toLowerCase();
  if (lower.endsWith('.jpg') || lower.endsWith('.jpeg')) {
    final img.Image rgb;
    if (decoded.hasAlpha) {
      final canvas = img.Image(width: decoded.width, height: decoded.height);
      img.fill(canvas, color: img.ColorRgb8(255, 255, 255));
      img.compositeImage(canvas, decoded);
      rgb = canvas;
    } else {
      rgb = decoded.numChannels == 3
          ? decoded
          : decoded.convert(numChannels: 3);
    }
    return (
      bytes: Uint8List.fromList(img.encodeJpg(rgb, quality: 92)),
      format: 'JPEG',
      width: decoded.width,
      height: decoded.height,
    );
  }
  return (
    bytes: pngBytes,
    format: 'PNG',
    width: decoded.width,
    height: decoded.height,
  );
}

/// 供 `compute` 在后台 isolate 调用的编码入口。
EncodedObsImage encodeImageForObsTask(
  ({Uint8List pngBytes, String objectName}) input,
) => encodeImageForObs(input.pngBytes, input.objectName);
