#pragma once

#include <JuceHeader.h>

using namespace juce;

template <typename SampleType>
class RingBuffer
{
public:
    RingBuffer(int numChannels, int numSamples)
        :
        numChannels(numChannels),
        numSamples(numSamples),
        audioData(numChannels, numSamples),
        fifo(numSamples)
    {

    }

    RingBuffer(const RingBuffer& other)
        : RingBuffer(other.numChannels, other.numSamples)
    {

    }

    RingBuffer(RingBuffer&& other)
        : RingBuffer(other.numChannels, other.numSamples)
    {

    }

    int write(const AudioBuffer<SampleType>& source, int startSample, int numSamples)
    {
        auto numToDo = jmin(this->numSamples, numSamples);

        // Only the consumer moves the read position, so the producer cannot clear the backlog itself.
        // It drops this block and tells the consumer to skip the stale backlog.
        if (fifo.getFreeSpace() < numToDo) {
            overflowed = true;
            return 0;
        }

        auto w = fifo.write(numToDo);

        auto channels = jmin(source.getNumChannels(), numChannels);

        for (int i = 0; i < channels; i++) {
            auto src = source.getReadPointer(i, startSample);
            auto dest = audioData.getWritePointer(i);

            if (w.blockSize1 > 0) {
                FloatVectorOperations::copy(dest + w.startIndex1, src, w.blockSize1);
            }

            if (w.blockSize2 > 0) {
                FloatVectorOperations::copy(dest + w.startIndex2, src + w.blockSize1, w.blockSize2);
            }
        }

        return w.blockSize1 + w.blockSize2;
    }

    int read(AudioBuffer<SampleType>& dest, int numSamples)
    {
        if (overflowed.exchange(false)) {
            // The consumer fell behind, so what is queued is stale. Skip it, as the old reset did.
            fifo.read(fifo.getNumReady());
        }

        auto numToDo = jmin(fifo.getNumReady(), dest.getNumSamples(), numSamples);
        auto channels = jmin(dest.getNumChannels(), numChannels);

        auto r = fifo.read(numToDo);

        for (int i = 0; i < channels; i++) {
            if (r.blockSize1 > 0) {
                dest.copyFrom(i, 0, audioData, i, r.startIndex1, r.blockSize1);
            }

            if (r.blockSize2 > 0) {
                dest.copyFrom(i, r.blockSize1, audioData, i, r.startIndex2, r.blockSize2);
            }
        }

        return r.blockSize1 + r.blockSize2;
    }

    uint32_t getNumReady() const { return (uint32_t)fifo.getNumReady(); }

private:
    int numChannels;
    int numSamples;

    AudioBuffer<SampleType> audioData;
    AbstractFifo fifo;
    std::atomic<bool> overflowed { false };
};
