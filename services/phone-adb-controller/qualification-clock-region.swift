// 只识别从录像原帧裁下的数字时码区域。整帧继续使用原有中英文 OCR。
import Foundation
import Vision

let image = URL(fileURLWithPath: CommandLine.arguments[1])
let request = VNRecognizeTextRequest()
request.recognitionLevel = .accurate
request.recognitionLanguages = ["en-US"]
request.usesLanguageCorrection = false
try VNImageRequestHandler(url: image).perform([request])

struct ClockLine: Encodable {
    let text: String
    let confidence: Float
}
let lines = (request.results ?? []).compactMap { observation in
    observation.topCandidates(1).first.map { ClockLine(text: $0.string, confidence: $0.confidence) }
}
FileHandle.standardOutput.write(try JSONEncoder().encode(lines))
