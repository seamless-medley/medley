#include <Medley.h>
#include <chrono>
#include "processor.h"

using namespace std::literals::chrono_literals;

namespace audio_req {

AudioRequestProcessor::AudioRequestProcessor(std::shared_ptr<AudioRequest> request, const Napi::Env& env)
            : AsyncWorker(env),
            request(request)
{

}

AudioRequestProcessor::AudioRequestProcessor(std::shared_ptr<AudioRequest> request, const Napi::Function& callback)
    : AsyncWorker(callback),
    request(request)
{

}

void AudioRequestProcessor::Process(uint64_t requestedNumSamples)
{
    auto outputBytesPerSample = request->outputBytesPerSample;
    auto numChannels = request->numChannels;

    auto numSamples = std::min((uint64_t)request->buffer.getNumReady(), requestedNumSamples);

    if (numSamples == 0) {
        return;
    }

    juce::AudioBuffer<float> tempBuffer(numChannels, numSamples);
    request->buffer.read(tempBuffer, numSamples);

    request->currentTime += (numSamples / (double)request->inSampleRate) * 1000;
    auto gain = request->fader.update(request->currentTime);

    tempBuffer.applyGainRamp(0, numSamples, request->lastGain, gain);
    request->lastGain = gain;

    juce::AudioBuffer<float>* sourceBuffer = &tempBuffer;
    std::unique_ptr<juce::AudioBuffer<float>> resampleBuffer;
    auto outSamples = numSamples;

    if (request->inSampleRate != request->requestedSampleRate)
    {
        // Give the resampler more room than the exact ratio needs.
        // With an exact size it can stop before it has taken all the input, and the input left over is lost,
        // because it was already read from the ring buffer.
        auto capacity = roundToInt(numSamples * (double)request->requestedSampleRate / (double)request->inSampleRate) + 32;
        resampleBuffer = std::make_unique<juce::AudioBuffer<float>>(numChannels, capacity);

        long used = 0;
        int actualSamples = 0;

        for (int i = 0; i < numChannels; i++) {
            actualSamples = request->resamplers[i]->process(
                tempBuffer.getReadPointer(i),
                numSamples,
                resampleBuffer->getWritePointer(i),
                capacity,
                used
            );
        }

        jassert(used == (long)numSamples);

        sourceBuffer = resampleBuffer.get();
        outSamples = actualSamples;
    }

    bytesReady = outSamples * numChannels * outputBytesPerSample;
    request->scratch.ensureSize(bytesReady);

    for (int i = 0; i < numChannels; i++) {
        request->converter->convertSamples(request->scratch.getData(), i, sourceBuffer->getReadPointer(i), 0, outSamples);
    }
}

}
