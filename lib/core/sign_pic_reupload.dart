import 'dart:convert';
import 'package:crypto/crypto.dart';
import 'contracts.dart';

/// 甩单签字图片补传接口路径（直接拼接在环境 baseUrl 后）。
const String signPicSavePath = '/cmdjs00301/agapi/pic/save';

/// 根据 picContent（Base64 字符串）计算 32 位小写 MD5。
String computePicMd5(String picContent) =>
    md5.convert(utf8.encode(picContent)).toString();

/// 甩单签字图片补传请求参数（POST /agapi/pic/save）。
class SignPicSaveRequest {
  final String crmId;
  final String picSeq;
  final String region;
  final String picContent;
  final String custType;
  final String signType;
  final String picMD5;

  SignPicSaveRequest({
    required String crmId,
    required String picSeq,
    required String region,
    required String picContent,
    String custType = '3',
    String signType = '1',
    String? picMD5,
  }) : crmId = crmId.trim(),
       picSeq = picSeq.trim(),
       region = region.trim(),
       picContent = picContent.trim(),
       custType = custType.trim(),
       signType = signType.trim(),
       picMD5 = (picMD5 ?? computePicMd5(picContent.trim())).trim();

  void validate() {
    if (crmId.isEmpty) throw const FormatException('请填写 crmId');
    if (picSeq.isEmpty) throw const FormatException('请填写 picSeq');
    if (region.isEmpty) throw const FormatException('请填写地市编码（region）');
    if (custType.isEmpty) throw const FormatException('请填写 custType');
    if (signType.isEmpty) throw const FormatException('请填写 signType');
    if (picContent.isEmpty) throw const FormatException('请先选择本地图片或从 OBS 加载图片');
  }

  /// 发送给 /agapi/pic/save 的完整请求体。
  Record toJson() => {
    'crmId': crmId,
    'picSeq': picSeq,
    'woSignList': [
      {
        'picMD5': picMD5,
        'custType': custType,
        'picContent': picContent,
        'signType': signType,
      },
    ],
    'region': region,
  };

  /// 用于推送前 JSON 预览；默认折叠过长的 picContent 以防界面卡顿，也可切换查看完整内容。
  String toPreviewJson({bool fullPicContent = false}) {
    final previewContent = (!fullPicContent && picContent.length > 120)
        ? '${picContent.substring(0, 120)}...（共 ${picContent.length} 字符，可点击展开完整 Base64）'
        : picContent;
    const encoder = JsonEncoder.withIndent('  ');
    return encoder.convert({
      'crmId': crmId,
      'picSeq': picSeq,
      'woSignList': [
        {
          'picMD5': picMD5,
          'custType': custType,
          'picContent': previewContent,
          'signType': signType,
        },
      ],
      'region': region,
    });
  }

  /// 写入接口记录与磁盘日志的精简请求体，避免整段 Base64 撑爆日志。
  Record toLogJson() => {
    'crmId': crmId,
    'picSeq': picSeq,
    'woSignList': [
      {
        'picMD5': picMD5,
        'custType': custType,
        'picContent': '<base64 省略，共 ${picContent.length} 字符>',
        'signType': signType,
      },
    ],
    'region': region,
  };
}

/// 甩单签字图片在 OBS 中的定位信息。
class SignPicObsTarget {
  final String bucketName;
  final String objectName;
  final String ext8;
  final bool bucketOverridden;

  const SignPicObsTarget({
    required this.bucketName,
    required this.objectName,
    this.ext8 = '0',
    this.bucketOverridden = false,
  });
}

/// 按地市拼接 receipt + region 作为桶名，文件名使用 picSeq.jpg。
SignPicObsTarget resolveSignPicObsTarget(
  String region,
  String picSeq,
  ConnectionSettings settings, {
  String ext8 = '0',
}) {
  final trimmedRegion = region.trim();
  final trimmedSeq = picSeq.trim();
  final bucketOverridden = settings.bucket.trim().isNotEmpty;
  if (!bucketOverridden && trimmedRegion.isEmpty) {
    throw const FormatException('请先填写地市编码（region），用于拼接 OBS 桶名');
  }
  if (trimmedSeq.isEmpty) {
    throw const FormatException('请先填写 picSeq，用于拼接 OBS 文件名');
  }
  final bucketName = bucketOverridden
      ? settings.bucket.trim()
      : 'receipt$trimmedRegion';
  final objectName = trimmedSeq.toLowerCase().endsWith('.jpg')
      ? trimmedSeq
      : '$trimmedSeq.jpg';
  return SignPicObsTarget(
    bucketName: bucketName,
    objectName: objectName,
    ext8: ext8.trim().isEmpty ? '0' : ext8.trim(),
    bucketOverridden: bucketOverridden,
  );
}

/// 甩单签字图片补传接口执行结果。
class SignPicSaveResult {
  final int statusCode;
  final String rawBody;
  final String location;
  final bool success;
  final String message;
  final int durationMs;

  const SignPicSaveResult({
    required this.statusCode,
    required this.rawBody,
    this.location = '',
    required this.success,
    required this.message,
    required this.durationMs,
  });

  /// 用于界面展开展示的完整响应详情（含状态码、重定向 Location 与原始响应体）。
  String get detail {
    final buf = StringBuffer('HTTP $statusCode · ${durationMs}ms');
    if (location.isNotEmpty) {
      buf.write('\nLocation: $location');
    }
    final trimmed = rawBody.trim();
    if (trimmed.isNotEmpty) {
      buf.write('\n\n$trimmed');
    } else {
      buf.write('\n\n<空响应体>');
    }
    return buf.toString();
  }
}

/// 解析 /agapi/pic/save 响应：HTTP 2xx 且未返回明确业务错误码时视为成功。
SignPicSaveResult parseSignPicSaveResponse(
  int statusCode,
  String rawBody,
  int durationMs, {
  Map<String, String> headers = const {},
}) {
  final trimmed = rawBody.trim();
  final location =
      (headers['location'] ?? headers['Location'] ?? '').trim();
  if (statusCode < 200 || statusCode >= 300) {
    final reason = location.isNotEmpty
        ? 'HTTP $statusCode（重定向至 $location）'
        : 'HTTP $statusCode：接口调用失败';
    return SignPicSaveResult(
      statusCode: statusCode,
      rawBody: rawBody,
      location: location,
      success: false,
      message: reason,
      durationMs: durationMs,
    );
  }
  if (trimmed.isEmpty) {
    return SignPicSaveResult(
      statusCode: statusCode,
      rawBody: rawBody,
      location: location,
      success: true,
      message: '补传成功（HTTP $statusCode）',
      durationMs: durationMs,
    );
  }
  try {
    final decoded = jsonDecode(trimmed);
    if (decoded is Map) {
      final code =
          decoded['result'] ?? decoded['retCode'] ?? decoded['code'];
      final desc =
          '${decoded['desc'] ?? decoded['retMsg'] ?? decoded['message'] ?? decoded['msg'] ?? ''}'
              .trim();
      if (code != null) {
        final codeStr = '$code'.trim();
        final ok = const {'0', '200', '0000', '000000', 'true', 'success'}
            .contains(codeStr.toLowerCase());
        return SignPicSaveResult(
          statusCode: statusCode,
          rawBody: rawBody,
          location: location,
          success: ok,
          message: ok
              ? (desc.isEmpty ? '补传成功（返回码 $codeStr）' : '补传成功：$desc')
              : (desc.isEmpty ? '服务端返回失败（返回码 $codeStr）' : '补传失败（$codeStr）：$desc'),
          durationMs: durationMs,
        );
      }
    }
  } catch (_) {
    // 非 JSON 响应按纯文本展示。
  }
  return SignPicSaveResult(
    statusCode: statusCode,
    rawBody: rawBody,
    location: location,
    success: true,
    message: '补传成功（HTTP $statusCode）',
    durationMs: durationMs,
  );
}
