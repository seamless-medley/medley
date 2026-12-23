#include "SecretRabbitCode.h"

SecretRabbitCode::SecretRabbitCode(int inRate, int outRate, SecretRabbitCode::Quality quality)
    :
    ratio((double)outRate / (double)inRate),
    quality(quality)
{
    state = src_new((int)quality, 1, &error);

    if (state) {
        reset();
    }
}

SecretRabbitCode::~SecretRabbitCode() {
    src_delete(state);
}

void SecretRabbitCode::reset() {
    if (state) {
        src_reset(state);
    }
}

int SecretRabbitCode::process(const float* in, long inNumSamples, float* out, long outNumSamples, long& numSamplesUsed) {
    if (!state) {
        numSamplesUsed = 0;
        return 0;
    }

    SRC_DATA data{
        in,
        out,
        inNumSamples,
        outNumSamples,
        0, 0,
        0,
        ratio
    };

    src_process(state, &data);

    numSamplesUsed = data.input_frames_used;

    return data.output_frames_gen;
}